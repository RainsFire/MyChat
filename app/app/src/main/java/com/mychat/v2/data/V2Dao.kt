package com.mychat.v2.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Dao
interface V2Dao {
    // ---- 同步状态 / 配对 / kv ----
    @Query("SELECT * FROM sync_state WHERE id = 0")
    fun sync(): SyncStateEntity?

    @Upsert
    fun putSync(s: SyncStateEntity)

    @Query("SELECT * FROM pairing WHERE id = 0")
    fun pairing(): PairingEntity?

    @Upsert
    fun putPairing(p: PairingEntity)

    @Query("DELETE FROM pairing")
    fun clearPairing()

    @Query("SELECT value FROM kv WHERE `key` = :key")
    fun kv(key: String): String?

    @Query("SELECT value FROM kv WHERE `key` = :key")
    fun kvFlow(key: String): Flow<String?>

    @Upsert
    fun putKv(e: KvEntity)

    // ---- 发件箱 ----
    @Query("SELECT * FROM outbox WHERE state IN ('QUEUED', 'SENDING', 'FAILED') ORDER BY createdAt")
    fun outboxPending(): List<OutboxEntity>

    @Upsert
    fun putOutbox(e: OutboxEntity)

    @Query("DELETE FROM outbox WHERE cid = :cid")
    fun deleteOutbox(cid: String)

    // ---- 会话 ----
    @Query("SELECT * FROM sessions ORDER BY lastActiveAt DESC")
    fun sessionsFlow(): Flow<List<SessionEntity>>

    @Query("SELECT * FROM sessions")
    fun sessions(): List<SessionEntity>

    @Query("DELETE FROM sessions WHERE sid = :sid")
    fun deleteSessionRow(sid: String)

    @Query("DELETE FROM chat_items WHERE sid = :sid")
    fun deleteItemsOf(sid: String)

    @Query("DELETE FROM turns WHERE sid = :sid")
    fun deleteTurnsOf(sid: String)

    @Query("DELETE FROM requests WHERE sid = :sid")
    fun deleteRequestsOf(sid: String)

    @Query("DELETE FROM settings_reviews WHERE sid = :sid")
    fun deleteReviewsOf(sid: String)

    /** 删除一个会话的全部本地数据 */
    @Transaction
    fun deleteSession(sid: String) {
        deleteItemsOf(sid)
        deleteTurnsOf(sid)
        deleteRequestsOf(sid)
        deleteReviewsOf(sid)
        deleteSessionRow(sid)
    }

    @Query("SELECT * FROM sessions WHERE sid = :sid")
    fun session(sid: String): SessionEntity?

    @Upsert
    fun putSession(s: SessionEntity)

    // ---- 聊天条目 ----
    @Query("SELECT * FROM chat_items WHERE sid = :sid ORDER BY ord")
    fun itemsFlow(sid: String): Flow<List<ChatItemEntity>>

    @Query("SELECT * FROM chat_items WHERE sid = :sid ORDER BY ord")
    fun items(sid: String): List<ChatItemEntity>

    /** 最后一段助手文字（通知预览用） */
    @Query("SELECT * FROM chat_items WHERE sid = :sid AND kind = 'text' ORDER BY ord DESC LIMIT 1")
    fun lastText(sid: String): ChatItemEntity?

    @Query("SELECT MAX(ord) FROM chat_items WHERE sid = :sid")
    fun maxOrd(sid: String): Double?

    @Query("SELECT MIN(ord) FROM chat_items WHERE sid = :sid")
    fun minOrd(sid: String): Double?

    @Query("SELECT * FROM chat_items WHERE cid = :cid")
    fun itemByCid(cid: String): ChatItemEntity?

    @Query("SELECT * FROM chat_items WHERE sid = :sid AND turnId = :turnId AND blockNo = :blockNo")
    fun block(sid: String, turnId: String, blockNo: Int): ChatItemEntity?

    @Query("SELECT * FROM chat_items WHERE toolUseId = :id")
    fun tool(id: String): ChatItemEntity?

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    fun insertItem(e: ChatItemEntity): Long

    @Upsert
    fun putItem(e: ChatItemEntity)

    @Query("UPDATE chat_items SET sendState = :state, note = :note WHERE cid = :cid")
    fun setSendState(cid: String, state: String, note: String?)

    /** 重新加载会话历史时：保留还没送达的本地消息，其余清掉 */
    @Query("DELETE FROM chat_items WHERE sid = :sid AND (sendState IS NULL OR sendState NOT IN ('QUEUED', 'SENDING', 'FAILED'))")
    fun clearLoaded(sid: String)

    // ---- 轮次 ----
    @Upsert
    fun putTurn(t: TurnEntity)

    @Query("SELECT * FROM turns WHERE turnId = :turnId")
    fun turn(turnId: String): TurnEntity?

    // ---- 审批 / 提问 ----
    @Upsert
    fun putRequest(r: RequestEntity)

    @Query("SELECT * FROM requests WHERE reqId = :reqId")
    fun request(reqId: String): RequestEntity?

    @Query("SELECT * FROM requests WHERE state = 'pending' ORDER BY createdAt")
    fun pendingRequestsFlow(): Flow<List<RequestEntity>>

    @Query("SELECT * FROM requests WHERE state = 'pending' ORDER BY createdAt")
    fun pendingRequests(): List<RequestEntity>

    /** epoch 变化：answered_requests 清空（5.3） */
    @Query("DELETE FROM requests")
    fun clearRequests()

    // ---- 设置文件确认 ----
    @Upsert
    fun putReview(r: SettingsReviewEntity)

    @Query("SELECT * FROM settings_reviews WHERE state = 'pending' ORDER BY createdAt")
    fun pendingReviewsFlow(): Flow<List<SettingsReviewEntity>>

    @Query("SELECT * FROM settings_reviews WHERE reviewId = :id")
    fun review(id: String): SettingsReviewEntity?
}
