package dev.acornd.console

import org.junit.Assert.assertNotNull
import org.junit.Test

class PlatformTlsVerifierTest {
    @Test
    fun systemCertificateVerifierIsPackaged() {
        val verifier = Class.forName("org.rustls.platformverifier.CertificateVerifier")
        assertNotNull(
            verifier.getDeclaredMethod(
                "verifyCertificateChain",
                android.content.Context::class.java,
                String::class.java,
                String::class.java,
                Array<String>::class.java,
                ByteArray::class.java,
                Long::class.javaPrimitiveType,
                Array<ByteArray>::class.java,
            ),
        )
    }
}
