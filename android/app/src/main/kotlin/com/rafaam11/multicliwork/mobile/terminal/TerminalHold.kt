package com.rafaam11.multicliwork.mobile.terminal

import com.rafaam11.multicliwork.mobile.remote.Scheduler

/** What [TerminalHold] asks of the kept pages; [TerminalViews] does it on the WebViews. */
interface TerminalPages {
    /** Loads this session's embed page from scratch: the first time, or after the page failed to load. */
    fun load(hostId: String, sessionId: String)

    /** Points the loaded page at this session by its hash, or at none: then it detaches and gives the PC its pane size back. */
    fun point(hostId: String, sessionId: String?)
}

/**
 * When a PC's kept terminal page holds its session. It holds it while the terminal is on screen with the app in
 * front, and for [RELEASE_DELAY_MS] after, so folding the phone or a quick look elsewhere does not reattach. Then
 * it lets go, so the PC gets its pane back at full size and no output streams to a page nobody sees. A page that
 * failed to load (the PC was out of reach) loads again the next time it is shown. Call it on one thread.
 */
class TerminalHold(private val scheduler: Scheduler, private val pages: TerminalPages) {
    private inner class Slot(val hostId: String, var sessionId: String) {
        var attached = true
        var failed = false
        var onScreen = false
        var shown = false
        val release = Runnable {
            if (!visible(this) && attached) {
                attached = false
                pages.point(hostId, null)
            }
        }
    }

    private val slots = mutableMapOf<String, Slot>()
    private var appForeground = false

    /** The terminal is about to show [sessionId] of this PC. */
    fun show(hostId: String, sessionId: String) {
        val slot = slots[hostId]
        if (slot == null) {
            val created = Slot(hostId, sessionId)
            slots[hostId] = created
            pages.load(hostId, sessionId)
            releaseLater(created)
            return
        }
        val moved = slot.sessionId != sessionId
        slot.sessionId = sessionId
        when {
            slot.failed -> reload(slot)
            moved || !slot.attached -> attach(slot)
        }
        if (!visible(slot)) releaseLater(slot)
    }

    /** The page's own load failed. */
    fun failed(hostId: String) {
        slots[hostId]?.failed = true
    }

    fun setOnScreen(hostId: String, onScreen: Boolean) {
        val slot = slots[hostId] ?: return
        slot.onScreen = onScreen
        update(slot)
    }

    fun appForegroundChanged(foreground: Boolean) {
        appForeground = foreground
        slots.values.forEach(::update)
    }

    /** On screen with the app in front: the page counts as the person looking at that session. */
    fun isVisible(hostId: String): Boolean = slots[hostId]?.let(::visible) == true

    /** The PC was removed or paired again: its next page starts from scratch. */
    fun forget(hostId: String) {
        slots.remove(hostId)?.let { scheduler.cancel(it.release) }
    }

    private fun visible(slot: Slot) = slot.onScreen && appForeground

    private fun update(slot: Slot) {
        val visible = visible(slot)
        if (visible == slot.shown) return
        slot.shown = visible
        if (!visible) {
            releaseLater(slot)
            return
        }
        scheduler.cancel(slot.release)
        when {
            slot.failed -> reload(slot)
            !slot.attached -> attach(slot)
        }
    }

    private fun releaseLater(slot: Slot) {
        scheduler.cancel(slot.release)
        scheduler.postDelayed(slot.release, RELEASE_DELAY_MS)
    }

    private fun attach(slot: Slot) {
        slot.attached = true
        pages.point(slot.hostId, slot.sessionId)
    }

    private fun reload(slot: Slot) {
        slot.failed = false
        slot.attached = true
        pages.load(slot.hostId, slot.sessionId)
    }

    companion object {
        const val RELEASE_DELAY_MS = 10_000L
    }
}
