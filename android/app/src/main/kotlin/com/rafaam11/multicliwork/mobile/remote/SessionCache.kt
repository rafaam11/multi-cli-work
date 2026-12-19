package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.data.KeyValueStore
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/** The last list a PC sent, shown at start until the PC answers. */
data class CachedHost(val savedAtMs: Long, val sessions: List<SessionSummary>)

@Serializable
private data class StoredSession(
    val id: String,
    val label: String,
    val status: String,
    val projectName: String? = null,
    val cwd: String? = null,
    val kind: String? = null,
    val worktreeBranch: String? = null,
    val updatedAt: String? = null,
    val hidden: Boolean = false,
)

@Serializable
private data class StoredHost(val savedAtMs: Long, val sessions: List<StoredSession>)

/**
 * Each PC's last session list, so the app opens on something. Only names, states and times are kept: no
 * prompts, replies, plans or pending requests touch the phone's storage.
 */
class SessionCache(private val store: KeyValueStore, private val nowMs: () -> Long) {
    private val json = Json { ignoreUnknownKeys = true }
    private val serializer = MapSerializer(String.serializer(), StoredHost.serializer())

    fun save(hostId: String, sessions: List<SessionSummary>) {
        val entry = StoredHost(nowMs(), sessions.map {
            StoredSession(it.id, it.label, it.status, it.projectName, it.cwd, it.kind, it.worktreeBranch, it.updatedAt, it.hidden)
        })
        write(stored() + (hostId to entry))
    }

    fun load(): Map<String, CachedHost> {
        val oldest = nowMs() - MAX_AGE_MS
        return stored().filterValues { it.savedAtMs >= oldest }.mapValues { (_, host) ->
            CachedHost(host.savedAtMs, host.sessions.map {
                SessionSummary(it.id, it.label, it.status, it.projectName, it.cwd, it.kind, it.worktreeBranch, updatedAt = it.updatedAt, hidden = it.hidden)
            })
        }
    }

    fun remove(hostId: String) = write(stored() - hostId)

    private fun stored(): Map<String, StoredHost> =
        store.get(KEY)?.let { raw -> runCatching { json.decodeFromString(serializer, raw) }.getOrNull() } ?: emptyMap()

    private fun write(entries: Map<String, StoredHost>) = store.put(KEY, json.encodeToString(serializer, entries))

    private companion object {
        const val KEY = "sessions"
        const val MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000L
    }
}
