package com.rafaam11.multicliwork.mobile.ui.nav

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

enum class AppTab { TURN, SESSIONS, ASSISTANTS, FLOW }

/** Where the app is. A tab, or a detail/full-screen layer over it. */
sealed interface Route {
    data class Tab(val tab: AppTab) : Route
    data class Read(val hostId: String, val sessionId: String) : Route
    data class Terminal(val hostId: String, val sessionId: String) : Route
    data class AssistantRoom(val roomId: String) : Route
    data class AssistantMail(val file: String, val fromRoomId: String? = null) : Route
    data object AssistantCompose : Route
    data object Pcs : Route
}

/**
 * The app's navigation rule: at most one layer over a tab (except opening a mail from inside a room,
 * which returns to that room on Back). Opening a tab clears the open layer.
 */
class AppNav(start: AppTab = AppTab.TURN) {
    private val state = MutableStateFlow<Route>(Route.Tab(start))
    val route: StateFlow<Route> = state

    /** The tab under whatever layer is open. */
    var tab: AppTab = start
        private set

    fun open(route: Route) {
        if (route is Route.Tab) tab = route.tab
        state.value = route
    }

    /** Closes the open layer. False when a tab is already showing — then Back leaves the app. */
    fun back(): Boolean {
        val current = state.value
        if (current is Route.Tab) return false
        state.value = when {
            current is Route.AssistantMail && current.fromRoomId != null -> Route.AssistantRoom(current.fromRoomId)
            else -> Route.Tab(tab)
        }
        return true
    }
}
