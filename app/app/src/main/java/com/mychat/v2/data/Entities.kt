package com.mychat.v2.data

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * v2 本地数据库的表（设计文档 7.1）。与 v1 的 mychat.db 分开存放（DV-9），v1 消息导入为只读会话。
 */

@Entity(tableName = "sync_state")
data class SyncStateEntity(@PrimaryKey val id: Int = 0, val lastSeq: Long, val epoch: String?)

@Entity(tableName = "pairing")
data class PairingEntity(@PrimaryKey val id: Int = 0, val macPub: ByteArray, val relayUrl: String, val pairedAt: Long)

@Entity(tableName = "outbox")
data class OutboxEntity(@PrimaryKey val cid: String, val json: String, val state: String, val attempts: Int, val createdAt: Long)

@Entity(tableName = "sessions")
data class SessionEntity(
    @PrimaryKey val sid: String,
    val title: String? = null,
    val cwd: String? = null,
    val model: String? = null,
    val mode: String? = null,
    val lastActiveAt: Long = 0,
    val costUsd: Double = 0.0,
    val readOnly: Boolean = false,
)

/**
 * 聊天界面里的一项：用户消息、助手文本块、思考块、工具调用、系统提示。
 * ord 是会话内的显示顺序（插入时取当前最大值 + 1；加载更早的历史时取最小值 - n）。
 */
@Entity(
    tableName = "chat_items",
    indices = [
        Index(value = ["sid", "ord"]),
        Index(value = ["cid"], unique = true),
        Index(value = ["sid", "turnId", "blockNo"], unique = true),
        Index(value = ["toolUseId"], unique = true),
        Index(value = ["uuid", "part"], unique = true),
    ],
)
data class ChatItemEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val sid: String,
    /** user | text | thinking | tool | image | system */
    val kind: String,
    val ord: Double,
    val text: String = "",
    val cid: String? = null,
    val turnId: String? = null,
    val blockNo: Int? = null,
    val toolUseId: String? = null,
    /** 来自 session_history 的条目：消息 uuid + 块序号 */
    val uuid: String? = null,
    val part: Int? = null,
    /** 工具名、input、结果摘要、图片缩略图等 */
    val json: String? = null,
    /** 用户消息的发送状态（11.8）：QUEUED SENDING DELIVERED FAILED WITHDRAWN PROCESSING DONE REJECTED CANCELLING CANCELLED */
    val sendState: String? = null,
    /** DONE 但不是 completed 时的 outcome，REJECTED 时的错误码 */
    val note: String? = null,
    val isFinal: Boolean = false,
    val createdAt: Long = 0,
)

@Entity(tableName = "turns")
data class TurnEntity(
    @PrimaryKey val turnId: String,
    val sid: String,
    val cidsJson: String,
    val outcome: String? = null,
    val costUsd: Double? = null,
    val startedAt: Long = 0,
)

/** 审批与提问（answered_requests 合并在这里：state = answered 时保存答案，防止重复作答） */
@Entity(tableName = "requests", indices = [Index("sid"), Index("state")])
data class RequestEntity(
    @PrimaryKey val reqId: String,
    val sid: String?,
    /** permission | question */
    val kind: String,
    val json: String,
    /** pending | answered | cancelled */
    val state: String,
    val answerJson: String? = null,
    val cancelReason: String? = null,
    /** 本机时钟的过期时间（收到时 now + expiresInSec） */
    val expiresAt: Long,
    val createdAt: Long,
)

@Entity(tableName = "settings_reviews")
data class SettingsReviewEntity(
    @PrimaryKey val reviewId: String,
    val sid: String?,
    val json: String,
    /** pending | decided */
    val state: String,
    val createdAt: Long,
)

@Entity(tableName = "kv")
data class KvEntity(@PrimaryKey val key: String, val value: String)
