package com.rafaam11.multicliwork.mobile.ui.sessions

import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.HostView

enum class GroupKind { PROJECT, NO_PROJECT, HIDDEN }

data class SessionGroup(val title: String, val sessions: List<SessionSummary>, val kind: GroupKind = GroupKind.PROJECT)

data class HostSection(val host: HostView, val groups: List<SessionGroup>)

const val NO_PROJECT = "프로젝트 없음"
const val HIDDEN = "숨김"

/**
 * The sessions tab: each PC in pairing order, its sessions by project name. Sessions without a project come
 * after the projects, and sessions hidden on the PC's main window last, in one group of their own.
 */
fun sessionSections(board: Board, hostFilter: String?): List<HostSection> =
    board.hosts.filter { hostFilter == null || it.hostId == hostFilter }.map { host ->
        val (hidden, shown) = host.sessions.partition { it.hidden }
        val byProject = shown.filter { it.projectName != null }.groupBy { it.projectName!! }
            .entries
            .sortedWith(compareBy<Map.Entry<String, List<SessionSummary>>>({ it.key.lowercase() }, { it.key }))
            .map { (name, sessions) -> SessionGroup(name, sessions, GroupKind.PROJECT) }
        val loose = shown.filter { it.projectName == null }
        HostSection(host, byProject + listOfNotNull(
            loose.takeIf { it.isNotEmpty() }?.let { SessionGroup(NO_PROJECT, it, GroupKind.NO_PROJECT) },
            hidden.takeIf { it.isNotEmpty() }?.let { SessionGroup(HIDDEN, it, GroupKind.HIDDEN) },
        ))
    }
