package com.xvj.app

import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * 点歌窗 MV 的羽毛边渲染（只有点歌窗配了 feather>0 时才走这条路）：
 * ExoPlayer 解码到本类持有的 SurfaceTexture，每来一帧按点歌窗的羽化参数（与 HDMI 采集同一套
 * 不规则毛边 + 飞白碎点 + 预乘 alpha 着色器）画到一块 TextureView 的 SurfaceTexture 上。
 *
 * 为什么另起一条：MV 原来的 SurfaceView 由 SurfaceFlinger 直接硬件合成，不经着色器也没有 alpha 通路，
 * 羽化对它不生效；feather=0 仍走 SurfaceView 快路，这里只服务开了羽化的点歌窗。
 * 线程：全部在自带线程 xvj-mvgl 上跑（EGL 上下文、SurfaceTexture、输出 EGLSurface 都归它）。
 */
class MvGlRenderer(private val tag: String, private val log: (msg: String, level: String) -> Unit) {

    companion object {
        private const val VERT = """
            uniform mat4 uST;
            attribute vec2 aPos;
            attribute vec2 aTex;
            varying vec2 vTex;
            varying vec2 vUv;
            void main() {
                gl_Position = vec4(aPos, 0.0, 1.0);
                vTex = (uST * vec4(aTex, 0.0, 1.0)).xy;
                vUv = aTex;
            }
        """
        // 噪声/阈值/预乘与 HdmiGl.kt 的羽化着色器逐行一致（同一块点歌窗看同一套毛边）；
        // 颜色不做有限范围展开：MV 解码出来就是全范围 RGB，展开会发灰发白
        private const val FRAG = """
            #extension GL_OES_EGL_image_external : require
            #ifdef GL_FRAGMENT_PRECISION_HIGH
            precision highp float;
            #else
            precision mediump float;
            #endif
            varying vec2 vTex;
            varying vec2 vUv;
            uniform samplerExternalOES sTex;
            uniform vec2 uAxis;
            uniform float uFeather;
            uniform float uRough;
            uniform float uSpeckle;
            uniform float uSeed;

            float hash21(vec2 p) {
                p = fract(p * vec2(127.1, 311.7) + vec2(uSeed * 0.618));
                p += dot(p, p + 34.56);
                return fract(p.x * p.y);
            }
            float vnoise(vec2 p) {
                vec2 i = floor(p);
                vec2 f = fract(p);
                f = f * f * (3.0 - 2.0 * f);
                float a = hash21(i);
                float b = hash21(i + vec2(1.0, 0.0));
                float c = hash21(i + vec2(0.0, 1.0));
                float d = hash21(i + vec2(1.0, 1.0));
                return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
            }
            float edgeNoise(vec2 p) {
                return vnoise(p) * 0.62 + vnoise(p * 2.37 + vec2(5.2, 1.3)) * 0.38;
            }
            void main() {
                vec3 c = texture2D(sTex, vTex).rgb;
                // 与 HdmiGl FRAG 逐行同源；HDMI 版此处多一行 BT.601 limited→full 换算，
                // MV 片源已是全量程 RGB 不做。其余（噪声/reach/speckle/预乘输出）改动必须两边同步。
                if (uFeather <= 0.0) {
                    gl_FragColor = vec4(c, 1.0);
                    return;
                }
                vec2 p = vUv * uAxis;
                float d = min(min(p.x, uAxis.x - p.x), min(p.y, uAxis.y - p.y));
                float f = uFeather;
                float reach = f * (1.0 + uRough * 1.15);
                float a = 1.0;
                if (d < reach) {
                    float n = edgeNoise(p / f * 2.2);
                    float t = (d - (n - 0.22) * f * uRough * 1.15) / f;
                    a = smoothstep(0.0, 1.0, t);
                    if (uSpeckle > 0.0 && d < f * 1.35) {
                        float sp = vnoise(p / f * 13.0 + vec2(31.7, 57.1));
                        float dots = smoothstep(0.80 - 0.22 * uSpeckle, 0.94, sp);
                        dots *= 1.0 - smoothstep(0.75, 1.35, d / f);
                        c = mix(c, vec3(1.0), dots * 0.85);
                        a = max(a, dots);
                    }
                }
                gl_FragColor = vec4(c * a, a);
            }
        """
        /** 顶点：位置 + 纹理坐标（左下为 0,0，与 SurfaceTexture 变换矩阵的惯例一致） */
        private val VERTS = floatArrayOf(
            -1f, -1f, 0f, 0f,
             1f, -1f, 1f, 0f,
            -1f,  1f, 0f, 1f,
             1f,  1f, 1f, 1f,
        )
    }

    private val thread = HandlerThread("xvj-mvgl").apply { start() }
    private val handler = Handler(thread.looper)

    private var dpy: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var ctx: EGLContext = EGL14.EGL_NO_CONTEXT
    private var cfg: EGLConfig? = null
    /** 保活用的 1×1 pbuffer：没有输出窗在画的时候也得有个 current surface 才能 updateTexImage */
    private var pbuffer: EGLSurface = EGL14.EGL_NO_SURFACE
    private var tex = 0
    private var program = 0
    private var aPos = -1
    private var aTex = -1
    private var uST = -1
    private var uTex = -1
    private var uAxis = -1
    private var uFeather = -1
    private var uRough = -1
    private var uSpeckle = -1
    private var uSeed = -1
    private val stMatrix = FloatArray(16)
    private val quad: FloatBuffer =
        ByteBuffer.allocateDirect(VERTS.size * 4).order(ByteOrder.nativeOrder())
            .asFloatBuffer().apply { put(VERTS); position(0) }

    /** 播放器往这里出帧（start 成功后可用） */
    @Volatile var inputSurface: Surface? = null
        private set
    private var st: SurfaceTexture? = null
    private var ready = false
    private var hasFrame = false
    private var feather: HdmiFeather = HdmiFeather.NONE

    /** TextureView 的 Surface（输出）：attachOutput / detachOutput 由主线程投递到本线程 */
    private var outSurface: Surface? = null
    private var outEgl: EGLSurface = EGL14.EGL_NO_SURFACE
    private var outW = 0
    private var outH = 0
    private var outFailed = false
    private val qv = IntArray(1)

    /** 同步起线程、建 EGL 与输入 SurfaceTexture；成功才返回 true（失败时调用方回退 SurfaceView 老路） */
    fun start(): Boolean {
        val latch = CountDownLatch(1)
        var ok = false
        handler.post {
            ok = startOnThread()
            latch.countDown()
        }
        return try {
            latch.await(3000, TimeUnit.MILLISECONDS) && ok
        } catch (e: InterruptedException) {
            false
        }
    }

    private fun startOnThread(): Boolean {
        if (ready) return true
        try {
            dpy = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            if (dpy === EGL14.EGL_NO_DISPLAY) return fail("eglGetDisplay 失败")
            val ver = IntArray(2)
            if (!EGL14.eglInitialize(dpy, ver, 0, ver, 1)) return fail("eglInitialize 失败")
            val cfgAttrs = intArrayOf(
                EGL14.EGL_RED_SIZE, 8,
                EGL14.EGL_GREEN_SIZE, 8,
                EGL14.EGL_BLUE_SIZE, 8,
                EGL14.EGL_ALPHA_SIZE, 8,
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT,
                EGL14.EGL_NONE
            )
            val cfgs = arrayOfNulls<EGLConfig>(1)
            val n = IntArray(1)
            if (!EGL14.eglChooseConfig(dpy, cfgAttrs, 0, cfgs, 0, 1, n, 0) || n[0] < 1) {
                return fail("eglChooseConfig 失败")
            }
            val chosen = cfgs[0] ?: return fail("eglChooseConfig 返回空配置")
            cfg = chosen
            ctx = EGL14.eglCreateContext(
                dpy, chosen, EGL14.EGL_NO_CONTEXT,
                intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0
            )
            if (ctx === EGL14.EGL_NO_CONTEXT) return fail("eglCreateContext 失败")
            pbuffer = EGL14.eglCreatePbufferSurface(
                dpy, chosen,
                intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0
            )
            if (pbuffer === EGL14.EGL_NO_SURFACE) return fail("eglCreatePbufferSurface 失败")
            if (!EGL14.eglMakeCurrent(dpy, pbuffer, pbuffer, ctx)) return fail("eglMakeCurrent 失败")

            program = buildProgram(VERT, FRAG)
            if (program == 0) return fail("着色器编译失败")
            aPos = GLES20.glGetAttribLocation(program, "aPos")
            aTex = GLES20.glGetAttribLocation(program, "aTex")
            uST = GLES20.glGetUniformLocation(program, "uST")
            uTex = GLES20.glGetUniformLocation(program, "sTex")
            uAxis = GLES20.glGetUniformLocation(program, "uAxis")
            uFeather = GLES20.glGetUniformLocation(program, "uFeather")
            uRough = GLES20.glGetUniformLocation(program, "uRough")
            uSpeckle = GLES20.glGetUniformLocation(program, "uSpeckle")
            uSeed = GLES20.glGetUniformLocation(program, "uSeed")

            val ids = IntArray(1)
            GLES20.glGenTextures(1, ids, 0)
            tex = ids[0]
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

            val s = SurfaceTexture(tex)
            // 不钉 setDefaultBufferSize：视翰曲库 1080p/4K 片源混合，曾按台架口径钉死 1080p，
            // 4K 解码帧写进 1080p 几何的缓冲导致 UV 行距错位、画面下半整块发绿（现场 BUG「有时」）。
            // 缓冲几何交还生产者（MediaCodec 按解码分辨率自定）；台架内存顾虑由上游 LoadControl 兜底。
            s.setOnFrameAvailableListener(SurfaceTexture.OnFrameAvailableListener { drawFrame(true) }, handler)
            st = s
            inputSurface = Surface(s)
            ready = true
            log("$tag：羽化渲染器就绪（输入缓冲几何随解码分辨率 → TextureView）", "INFO")
            return true
        } catch (e: Exception) {
            return fail("初始化异常 ${e.message}")
        }
    }

    /** 输出槽接上 TextureView 的 Surface：接上时若已有上一帧就先补画一帧，别等下一帧才亮 */
    fun attachOutput(surface: Surface) {
        handler.post {
            if (outSurface !== surface) {
                destroyOutput()
                outSurface = surface
                outFailed = false
            }
            if (hasFrame) drawFrame(false)
        }
    }

    fun detachOutput(surface: Surface) {
        val latch = CountDownLatch(1)
        handler.post {
            if (outSurface === surface) {
                destroyOutput()
                outSurface = null
            }
            latch.countDown()
        }
        try {
            latch.await(500, TimeUnit.MILLISECONDS)
        } catch (e: InterruptedException) {
        }
    }

    /** 更新羽化参数：下一帧就生效；暂停时也立刻用最后一帧重画一张，拖滑条能当场看见 */
    fun setFeather(f: HdmiFeather) {
        handler.post {
            feather = f
            if (hasFrame) drawFrame(false)
        }
    }

    /** 来一帧（或参数变了重画最后一帧）：更新纹理，再画到输出 TextureView */
    private fun drawFrame(update: Boolean) {
        if (!ready) return
        val s = st ?: return
        if (!EGL14.eglMakeCurrent(dpy, pbuffer, pbuffer, ctx)) return
        if (update) {
            try {
                s.updateTexImage()
                s.getTransformMatrix(stMatrix)
                hasFrame = true
            } catch (e: Exception) {
                return
            }
        } else if (!hasFrame) {
            return
        }
        val out = outSurface ?: return
        drawInto(out)
        // 别把输出 Surface 一直挂在上下文上，窗口销毁时才不会卡
        EGL14.eglMakeCurrent(dpy, pbuffer, pbuffer, ctx)
    }

    private fun drawInto(surface: Surface) {
        if (outFailed) return
        val conf = cfg ?: return
        if (outEgl === EGL14.EGL_NO_SURFACE) {
            val created: EGLSurface? = try {
                EGL14.eglCreateWindowSurface(dpy, conf, surface, intArrayOf(EGL14.EGL_NONE), 0)
            } catch (e: Exception) {
                null
            }
            if (created == null || created === EGL14.EGL_NO_SURFACE) {
                outFailed = true
                log("$tag：输出 TextureView 建 Surface 失败", "WARN")
                return
            }
            outEgl = created
        }
        // 每帧重查：容器改尺寸/拖动后 BufferQueue 换了尺寸，viewport 不跟就会只画在左下角一块
        val nw = queryDim(EGL14.EGL_WIDTH)
        val nh = queryDim(EGL14.EGL_HEIGHT)
        if (nw > 0 && nh > 0 && (nw != outW || nh != outH)) {
            outW = nw
            outH = nh
        }
        if (outW <= 0 || outH <= 0) return
        if (!EGL14.eglMakeCurrent(dpy, outEgl, outEgl, ctx)) {
            destroyOutputEgl()
            return
        }
        EGL14.eglSwapInterval(dpy, 0)
        GLES20.glViewport(0, 0, outW, outH)
        // alpha 0 清屏：羽化区之外要透出下层画面（feather=0 时片元整屏不透明）
        GLES20.glClearColor(0f, 0f, 0f, 0f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        GLES20.glUseProgram(program)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex)
        GLES20.glUniform1i(uTex, 0)
        GLES20.glUniformMatrix4fv(uST, 1, false, stMatrix, 0)
        val shortSide = minOf(outW, outH).toFloat()
        GLES20.glUniform2f(uAxis, outW / shortSide, outH / shortSide)
        GLES20.glUniform1f(uFeather, feather.width)
        GLES20.glUniform1f(uRough, feather.rough)
        GLES20.glUniform1f(uSpeckle, feather.speckle)
        GLES20.glUniform1f(uSeed, feather.seed)
        quad.position(0)
        GLES20.glEnableVertexAttribArray(aPos)
        GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 16, quad)
        quad.position(2)
        GLES20.glEnableVertexAttribArray(aTex)
        GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 16, quad)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        GLES20.glDisableVertexAttribArray(aPos)
        GLES20.glDisableVertexAttribArray(aTex)
        if (!EGL14.eglSwapBuffers(dpy, outEgl)) {
            // TextureView 换尺寸/销毁时旧表面可能整块作废：丢掉，下一帧按新尺寸重建
            destroyOutputEgl()
        }
    }

    private fun queryDim(what: Int): Int {
        return try {
            if (EGL14.eglQuerySurface(dpy, outEgl, what, qv, 0)) qv[0] else 0
        } catch (e: Exception) {
            0
        }
    }

    private fun destroyOutputEgl() {
        if (outEgl !== EGL14.EGL_NO_SURFACE) {
            try { EGL14.eglDestroySurface(dpy, outEgl) } catch (e: Exception) {}
        }
        outEgl = EGL14.EGL_NO_SURFACE
        outW = 0
        outH = 0
    }

    private fun destroyOutput() {
        destroyOutputEgl()
        outFailed = false
    }

    fun shutdown() {
        handler.post {
            destroyOutputEgl()
            outSurface = null
            try { inputSurface?.release() } catch (e: Exception) {}
            inputSurface = null
            try { st?.release() } catch (e: Exception) {}
            st = null
            if (dpy !== EGL14.EGL_NO_DISPLAY) {
                try {
                    if (ctx !== EGL14.EGL_NO_CONTEXT && pbuffer !== EGL14.EGL_NO_SURFACE) {
                        EGL14.eglMakeCurrent(dpy, pbuffer, pbuffer, ctx)
                        if (tex != 0) GLES20.glDeleteTextures(1, intArrayOf(tex), 0)
                        if (program != 0) GLES20.glDeleteProgram(program)
                    }
                    EGL14.eglMakeCurrent(dpy, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
                    if (pbuffer !== EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(dpy, pbuffer)
                    if (ctx !== EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(dpy, ctx)
                    EGL14.eglTerminate(dpy)
                } catch (e: Exception) {}
            }
            pbuffer = EGL14.EGL_NO_SURFACE
            ctx = EGL14.EGL_NO_CONTEXT
            dpy = EGL14.EGL_NO_DISPLAY
            tex = 0
            program = 0
            ready = false
            hasFrame = false
            thread.quitSafely()
        }
    }

    private fun fail(why: String): Boolean {
        log("$tag：羽化渲染器初始化失败（$why）", "ERROR")
        return false
    }

    private fun buildProgram(vs: String, fs: String): Int {
        val v = compile(GLES20.GL_VERTEX_SHADER, vs) ?: return 0
        val f = compile(GLES20.GL_FRAGMENT_SHADER, fs) ?: return 0
        val p = GLES20.glCreateProgram()
        GLES20.glAttachShader(p, v)
        GLES20.glAttachShader(p, f)
        GLES20.glLinkProgram(p)
        val ok = IntArray(1)
        GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0)
        GLES20.glDeleteShader(v)
        GLES20.glDeleteShader(f)
        if (ok[0] == 0) {
            log("$tag：着色器链接失败 ${GLES20.glGetProgramInfoLog(p)}", "ERROR")
            GLES20.glDeleteProgram(p)
            return 0
        }
        return p
    }

    private fun compile(type: Int, src: String): Int? {
        val s = GLES20.glCreateShader(type)
        GLES20.glShaderSource(s, src)
        GLES20.glCompileShader(s)
        val ok = IntArray(1)
        GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, ok, 0)
        if (ok[0] == 0) {
            log("$tag：着色器编译失败 ${GLES20.glGetShaderInfoLog(s)}", "ERROR")
            GLES20.glDeleteShader(s)
            return null
        }
        return s
    }
}
