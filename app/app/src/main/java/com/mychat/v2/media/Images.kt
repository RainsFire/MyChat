package com.mychat.v2.media

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream

/**
 * 发图前的处理（设计文档 6.1 / IM-04 / IM-05）：
 * - 长边缩到 1568px，JPEG 质量 80；超过 1.5 MB 就逐步降低质量；
 * - JPEG / PNG / WebP / HEIC 都用 ImageDecoder（API 28+）解码后统一转成 JPEG，透明背景铺白；
 * - 另存一张 256px 的缩略图，只在本机聊天记录里显示，不发出去。
 */
object Images {
    const val MAX_COUNT = 5
    const val MAX_EDGE = 1568
    const val THUMB_EDGE = 256
    const val MAX_BYTES = 1_500_000
    private const val QUALITY = 80

    class Prepared(val jpeg: ByteArray, val thumb: ByteArray, val width: Int, val height: Int) {
        val base64: String get() = Base64.encodeToString(jpeg, Base64.NO_WRAP)
        val thumbBase64: String get() = Base64.encodeToString(thumb, Base64.NO_WRAP)
    }

    class UnsupportedImage(message: String) : Exception(message)

    /** 等比缩放后的尺寸：长边不超过 max，不放大 */
    fun fit(w: Int, h: Int, max: Int): Pair<Int, Int> {
        val long = maxOf(w, h)
        if (long <= max || long <= 0) return w to h
        val s = max.toDouble() / long
        return maxOf(1, Math.round(w * s).toInt()) to maxOf(1, Math.round(h * s).toInt())
    }

    fun prepare(cr: ContentResolver, uri: Uri): Prepared {
        val bmp = try {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(cr, uri)) { dec, info, _ ->
                // 解码时就缩小，4000×3000 的原图也不会占满内存
                val (w, h) = fit(info.size.width, info.size.height, MAX_EDGE)
                dec.setTargetSize(w, h)
                dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } catch (e: Exception) {
            throw UnsupportedImage("这张图片无法读取（可能是本机不支持的格式），请换一张或先转成 JPEG")
        }
        return fromBitmap(bmp)
    }

    fun fromBitmap(src: Bitmap): Prepared {
        val (w, h) = fit(src.width, src.height, MAX_EDGE)
        val big = flatten(if (w != src.width || h != src.height) Bitmap.createScaledBitmap(src, w, h, true) else src)
        var q = QUALITY
        var jpeg = encode(big, q)
        while (jpeg.size > MAX_BYTES && q > 30) {
            q -= 10
            jpeg = encode(big, q)
        }
        if (jpeg.size > MAX_BYTES) throw UnsupportedImage("图片压缩后仍超过 1.5 MB")
        val (tw, th) = fit(w, h, THUMB_EDGE)
        val thumb = encode(Bitmap.createScaledBitmap(big, tw, th, true), 70)
        return Prepared(jpeg, thumb, w, h)
    }

    /** JPEG 没有透明通道：透明部分铺白，免得变成黑色 */
    private fun flatten(b: Bitmap): Bitmap {
        if (!b.hasAlpha()) return b
        val out = Bitmap.createBitmap(b.width, b.height, Bitmap.Config.ARGB_8888)
        Canvas(out).apply { drawColor(Color.WHITE); drawBitmap(b, 0f, 0f, null) }
        return out
    }

    private fun encode(b: Bitmap, q: Int): ByteArray =
        ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.JPEG, q, it) }.toByteArray()
}
