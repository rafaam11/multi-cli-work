package com.rafaam11.multicliwork.mobile.web

import java.net.URI
import java.net.URLEncoder

object HostOrigin {
    fun startUrl(address: String) = "http://$address/mobile/"

    /**
     * 세션 하나를 여는 주소. 웹 UI는 `#session=`을 읽는다(wide-layout.ts의 sessionIdFromHash). [nonce]는
     * 같은 세션 알림을 다시 눌러도 해시가 달라져 hashchange가 나게 한다.
     */
    fun sessionUrl(address: String, sessionId: String, nonce: Long) =
        "${startUrl(address)}#session=${URLEncoder.encode(sessionId, "UTF-8").replace("+", "%20")}&n=$nonce"

    /** 네이티브 화면에 끼워 넣는 세션 하나의 터미널(PC v1.82.0부터의 `?ui=embed`). */
    fun embedUrl(address: String, sessionId: String) = "${startUrl(address)}?ui=embed#session=${encode(sessionId)}"

    /** 네이티브 흐름 탭에 끼워 넣는 실시간 흐름 화면(셸 0.5.0부터의 `?ui=flow`). */
    fun flowUrl(address: String) = "${startUrl(address)}?ui=flow"

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    /** 토큰을 가진 브리지가 붙은 WebView는 그 PC의 origin 밖으로 나가지 않는다. */
    fun isInside(address: String, url: String): Boolean {
        val uri = runCatching { URI(url) }.getOrNull() ?: return false
        if (uri.scheme != "http" || uri.rawAuthority == null) return false
        return uri.rawAuthority == address
    }
}
