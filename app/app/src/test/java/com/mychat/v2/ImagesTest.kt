package com.mychat.v2

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.mychat.v2.media.Images
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.random.Random

/** IM-04：大图压缩到长边 1568px、不超过 1.5 MB；缩略图 256px；透明背景铺白 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ImagesTest {
    @Test
    fun fit_keepsRatio_neverUpscales() {
        assertEquals(1568 to 1176, Images.fit(4000, 3000, 1568))
        assertEquals(1176 to 1568, Images.fit(3000, 4000, 1568))
        assertEquals(800 to 600, Images.fit(800, 600, 1568))
        assertEquals(256 to 1, Images.fit(10000, 10, 256))
    }

    @Test
    fun bigNoisyPhoto_compressedWithinLimits() {
        // 4000×3000 随机噪点：最难压缩的情况
        val w = 4000
        val h = 3000
        val rnd = Random(1)
        val px = IntArray(w * h) { rnd.nextInt() or (0xFF shl 24) }
        val src = Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
        val p = Images.fromBitmap(src)
        assertEquals(1568, p.width)
        assertEquals(1176, p.height)
        assertTrue("jpeg ${p.jpeg.size}", p.jpeg.size <= Images.MAX_BYTES)
        val t = BitmapFactory.decodeByteArray(p.thumb, 0, p.thumb.size)
        assertEquals(256, maxOf(t.width, t.height))
        val big = BitmapFactory.decodeByteArray(p.jpeg, 0, p.jpeg.size)
        assertEquals(1568, big.width)
    }

    @Test
    fun transparent_becomesWhite() {
        val src = Bitmap.createBitmap(100, 100, Bitmap.Config.ARGB_8888) // 全透明
        val p = Images.fromBitmap(src)
        val out = BitmapFactory.decodeByteArray(p.jpeg, 0, p.jpeg.size)
        val c = out.getPixel(50, 50)
        assertTrue("应接近白色: ${Integer.toHexString(c)}", (c and 0xFF) > 240 && ((c shr 8) and 0xFF) > 240)
    }
}
