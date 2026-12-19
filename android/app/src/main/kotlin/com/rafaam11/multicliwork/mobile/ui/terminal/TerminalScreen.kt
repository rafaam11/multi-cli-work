package com.rafaam11.multicliwork.mobile.ui.terminal

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.terminal.TerminalViews
import com.rafaam11.multicliwork.mobile.ui.Placeholder

/** The session's terminal, full screen: the PC's embed page in the PC's kept WebView. */
@Composable
fun TerminalScreen(host: Host?, sessionId: String, views: TerminalViews) {
    if (host == null) {
        Placeholder("이 PC는 더 없습니다")
        return
    }
    val view = remember(host, sessionId) { views.viewFor(host, sessionId) }
    DisposableEffect(host.hostId) {
        views.setOnScreen(host.hostId, true)
        onDispose { views.setOnScreen(host.hostId, false) }
    }
    AndroidView(
        factory = { context -> FrameLayout(context) },
        update = { container ->
            if (view.parent !== container) {
                (view.parent as? ViewGroup)?.removeView(view)
                container.removeAllViews()
                container.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
        },
        onRelease = { container -> container.removeAllViews() },
        modifier = Modifier.fillMaxSize(),
    )
}
