package com.mychat.v2.crypto

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * App 身份私钥：Android Keystore 中的 P-256 签名密钥，不可导出（设计文档 3.2）。
 * 删除身份 = 解除所有配对，需要重新扫码。
 */
class KeystoreSigner private constructor(private val alias: String) : Signer {
    companion object {
        const val DEFAULT_ALIAS = "mychat-v2-identity"
        private const val PROVIDER = "AndroidKeyStore"

        /** 读取已有身份，没有就生成 */
        fun loadOrCreate(alias: String = DEFAULT_ALIAS): KeystoreSigner {
            val ks = KeyStore.getInstance(PROVIDER).apply { load(null) }
            if (!ks.containsAlias(alias)) {
                val g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER)
                g.initialize(
                    KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                        .setDigests(KeyProperties.DIGEST_SHA256)
                        .build(),
                )
                g.generateKeyPair()
            }
            return KeystoreSigner(alias)
        }

        fun delete(alias: String = DEFAULT_ALIAS) {
            KeyStore.getInstance(PROVIDER).apply { load(null) }.deleteEntry(alias)
        }
    }

    private val ks = KeyStore.getInstance(PROVIDER).apply { load(null) }
    override val publicRaw: ByteArray = P256.rawOf(ks.getCertificate(alias).publicKey)

    override fun sign(data: ByteArray): ByteArray {
        val s = Signature.getInstance("SHA256withECDSA")
        s.initSign(ks.getKey(alias, null) as PrivateKey)
        s.update(data)
        return P256.derToP1363(s.sign())
    }
}
