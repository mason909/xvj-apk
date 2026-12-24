package com.xvj.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import java.io.File
import java.io.FileWriter
import java.io.PrintWriter

/**
 * 开机落屏：重启后直接进 XVJ，不停在系统"选择主屏幕"上，也不停在厂商桌面上。
 *
 * 2026-11-17 台架实况：重启后屏上是 ResolverActivity（选择主屏幕），系统里根本没有默认桌面
 * 记录 —— 触屏机没键鼠，这一下就是开不了机。根因不是 App 没自启，而是没有任何东西保证
 * "XVJ 是 HOME"。
 *
 * 2026-12-24 视翰 Meta-Mars1 实况：本机开机后停在阳光视翰自家桌面
 * （com.mobint.hololauncher.hd），XVJ 完全没起来。查下来两条硬事实：
 * 一、这台机的 su 只有 /system/xbin/su，权限位 -rwsr-x--- root:shell，应用 uid 没有执行位，
 * 本文件此前写死的 /system/bin/su 直接 error=2，整个开机动作等于没做；
 * 二、adb root 下把默认桌面设成 XVJ 后，重启能自动上屏（topResumedActivity 即 XVJ MainActivity），
 * 也就是说"谁是默认桌面"才是决定项，su 只是应用侧自己找回来的手段。
 *
 * 所以这里按三步走：先看系统解析出来的 HOME 是不是自己（是就什么都不做，避免每次开机白喊）；
 * 不是才尝试用 root 把默认桌面设回来并起画面，root 按多种 su 形态逐个探；
 * root 拿不到时退一步直接带 HOME 类目起 Activity —— Android 10+ 后台起 Activity 默认被拦，
 * 装机流程给过一次 SYSTEM_ALERT_WINDOW 的 appop 才走得通，走不通也只是白试，不弹框不重试。
 * 两条路都没成时往 xvj.log 写一条带上具体 adb 命令的告警，服务端日志页直接能看出该怎么修。
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val pkg = context.packageName
        if (isDefaultHome(context)) {
            Log.i(TAG, "开机落屏：默认桌面已是本应用，交给系统起屏")
            return
        }
        Thread {
            val sh = "cmd package set-home-activity $pkg/.MainActivity ; " + homeStartCmd(pkg)
            val su = if (Build.TYPE == "userdebug" || Build.TYPE == "eng") execSuAnywhere(sh) else null
            val code: Int? = if (su == null) null else {
                // 取到进程后统一走非空局部量：看门狗线程里再依赖可空判定，编译期可读性更差
                val p = su
                // su 若在等授权框，别让这条线程永远吊着：到点直接杀掉，画面由系统桌面兜底
                Thread { try { Thread.sleep(SU_WATCHDOG_MS); p.destroy() } catch (e: Exception) {} }.start()
                try {
                    p.waitFor()
                } catch (e: Exception) {
                    -1
                }
            }
            Log.i(TAG, "开机落屏 su code=$code")
            if (code == 0) {
                bootLog(context, "INFO", "开机落屏：已用 root 把默认桌面设回 XVJ 并起屏")
                return@Thread
            }
            // 没 root（或 root 没把事办成）：直接试一次起屏，成不成取决于装机流程给过的悬浮窗 appop
            val why = if (code == null) "应用侧拿不到 root（su 不可执行或非 debuggable 机型）"
                else "root 执行落屏命令失败(code=$code)"
            val launch = try {
                context.startActivity(Intent(context, MainActivity::class.java).apply {
                    addCategory(Intent.CATEGORY_HOME)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
                null
            } catch (e: Exception) {
                e.message ?: e.javaClass.simpleName
            }
            if (launch == null) bootLog(context, "WARN", "开机落屏：$why，已直接起屏成功（默认桌面仍非 XVJ，按 HOME 键会被抢回去）")
            else bootLog(context, "WARN", "开机落屏：$why，直接起屏亦失败($launch)。" +
                "装机需执行：adb shell cmd package set-home-activity $pkg/.MainActivity")
        }.start()
    }

    /** 系统按 MAIN+HOME 解析出来的落屏组件是不是自己（多个候选未设默认时解析到 ResolverActivity） */
    private fun isDefaultHome(context: Context): Boolean = try {
        val ri = context.packageManager.resolveActivity(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME),
            PackageManager.MATCH_DEFAULT_ONLY
        )
        ri?.activityInfo?.packageName == context.packageName
    } catch (e: Exception) {
        false
    }

    /**
     * su 在各家固件上路径与语法都不一样，逐个试：台架 CX3588 是 /system/bin/su 的 -c 形态
     * （已验证），视翰这类 AOSP su 是 su WHO COMMAND 形态且在 /system/xbin。
     * 起得来就返回进程，起不来返回 null；注意"起得来"不等于真拿到 root，退出码才算。
     */
    private fun execSuAnywhere(sh: String): Process? {
        val candidates = listOf(
            arrayOf("/system/bin/su", "-c", sh),
            arrayOf("/system/xbin/su", "-c", sh),
            arrayOf("su", "-c", sh),
            arrayOf("/system/xbin/su", "root", "sh", "-c", sh)
        )
        for (cmd in candidates) {
            try {
                return Runtime.getRuntime().exec(cmd)
            } catch (e: Exception) {
                Log.d(TAG, "su 候选不可用 ${cmd[0]}: ${e.message}")
            }
        }
        return null
    }

    /** 与 OTA 自启同一条形态：类目决定任务栈归属，裸 -n 会在 standard 栈另起实例（见 bringSelfByRoot） */
    private fun homeStartCmd(pkg: String): String =
        "am start -a android.intent.action.MAIN -c android.intent.category.HOME -n $pkg/.MainActivity"

    /**
     * 开机落屏的关键结论（含该跑哪条 adb 命令）写进与主进程同一份 xvj.log，格式与保活进程一致，
     * 服务端日志页直接能看 —— 现场不用连 adb 就知道这台机缺哪一步。
     */
    private fun bootLog(context: Context, level: String, msg: String) {
        if (level == "WARN") Log.w(TAG, msg) else Log.i(TAG, msg)
        if (level != "WARN") return
        try {
            PrintWriter(FileWriter(File(context.filesDir, "xvj.log"), true)).use {
                it.println("${System.currentTimeMillis()} WARN APP $msg")
            }
        } catch (e: Exception) {
            Log.w(TAG, "日志写入失败: ${e.message}")
        }
    }

    companion object {
        private const val TAG = "XVJBoot"
        private const val SU_WATCHDOG_MS = 15_000L
    }
}
