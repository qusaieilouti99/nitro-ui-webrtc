package com.margelo.nitro.webrtcprocessors

import android.graphics.Matrix
import android.opengl.GLES11Ext
import android.opengl.GLES20
import org.webrtc.GlShader
import org.webrtc.GlTextureFrameBuffer
import org.webrtc.GlUtil
import org.webrtc.RendererCommon
import org.webrtc.TextureBufferImpl
import org.webrtc.VideoFrame
import java.nio.FloatBuffer

/**
 * Hardware-accelerated OpenGL ES 2.0 video filter renderer running directly on WebRTC's
 * `SurfaceTextureHelper` EGL thread. Uses a 3-slot FBO ring pool to eliminate CPU pixel copies
 * while preventing encoder/renderer texture contention.
 */
internal class GlVideoFilterRenderer {
  private val fboPool = Array(3) { GlTextureFrameBuffer(GLES20.GL_RGBA) }
  private var poolIndex = 0

  private var oesShader: GlShader? = null
  private var rgbShader: GlShader? = null

  private val fullRectVerts: FloatBuffer = GlUtil.createFloatBuffer(
    floatArrayOf(
      -1f, -1f,
      1f, -1f,
      -1f, 1f,
      1f, 1f
    )
  )
  private val fullRectTex: FloatBuffer = GlUtil.createFloatBuffer(
    floatArrayOf(
      0f, 0f,
      1f, 0f,
      0f, 1f,
      1f, 1f
    )
  )

  fun processTextureFrame(
    frame: VideoFrame,
    texBuffer: TextureBufferImpl,
    filter: VideoFilterType,
    intensity: Double
  ): VideoFrame? {
    val width = texBuffer.width
    val height = texBuffer.height
    if (width <= 0 || height <= 0) return null

    val isOes = texBuffer.type == VideoFrame.TextureBuffer.Type.OES
    val shader = ensureShader(isOes) ?: return null

    val fbo = fboPool[poolIndex]
    poolIndex = (poolIndex + 1) % fboPool.size
    fbo.setSize(width, height)

    val prevFbo = IntArray(1)
    GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, prevFbo, 0)

    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo.frameBufferId)
    GLES20.glViewport(0, 0, width, height)

    shader.useProgram()
    val texMatrix = RendererCommon.convertMatrixFromAndroidGraphicsMatrix(texBuffer.transformMatrix)
    GLES20.glUniformMatrix4fv(shader.getUniformLocation("uTexMatrix"), 1, false, texMatrix, 0)
    GLES20.glUniform1i(shader.getUniformLocation("uFilterMode"), filter.value)
    GLES20.glUniform1f(shader.getUniformLocation("uIntensity"), intensity.toFloat())
    GLES20.glUniform2f(shader.getUniformLocation("uTexelSize"), 1f / width.toFloat(), 1f / height.toFloat())
    GLES20.glUniform1i(shader.getUniformLocation("uTex"), 0)

    shader.setVertexAttribArray("aPos", 2, fullRectVerts)
    shader.setVertexAttribArray("aTex", 2, fullRectTex)

    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    val texTarget = if (isOes) GLES11Ext.GL_TEXTURE_EXTERNAL_OES else GLES20.GL_TEXTURE_2D
    GLES20.glBindTexture(texTarget, texBuffer.textureId)

    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)

    GLES20.glBindTexture(texTarget, 0)
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, prevFbo[0])

    val outBuffer = TextureBufferImpl(
      width,
      height,
      VideoFrame.TextureBuffer.Type.RGB,
      fbo.textureId,
      Matrix(),
      texBuffer.toI420Handler,
      texBuffer.yuvConverter,
      null
    )
    return VideoFrame(outBuffer, frame.rotation, frame.timestampNs)
  }

  private fun ensureShader(isOes: Boolean): GlShader? {
    return try {
      if (isOes) {
        oesShader ?: GlShader(VERTEX_SHADER, buildFragmentShader(true)).also { oesShader = it }
      } else {
        rgbShader ?: GlShader(VERTEX_SHADER, buildFragmentShader(false)).also { rgbShader = it }
      }
    } catch (_: Throwable) {
      null
    }
  }

  companion object {
    private const val VERTEX_SHADER = """
      attribute vec4 aPos;
      attribute vec4 aTex;
      uniform mat4 uTexMatrix;
      varying vec2 vUv;
      void main() {
        gl_Position = aPos;
        vUv = (uTexMatrix * aTex).xy;
      }
    """

    private fun buildFragmentShader(isOes: Boolean): String {
      val header = if (isOes) {
        "#extension GL_OES_EGL_image_external : require\nprecision mediump float;\nuniform samplerExternalOES uTex;"
      } else {
        "precision mediump float;\nuniform sampler2D uTex;"
      }
      return """
        $header
        varying vec2 vUv;
        uniform int uFilterMode;
        uniform float uIntensity;
        uniform vec2 uTexelSize;

        void main() {
          vec4 c = texture2D(uTex, vUv);
          if (uFilterMode == 1) {
            // 9-tap separable-approximated Gaussian blur on GPU
            vec2 stepUv = uTexelSize * (2.0 + uIntensity * 8.0);
            vec4 sum = c * 0.22;
            sum += texture2D(uTex, vUv + vec2(stepUv.x, 0.0)) * 0.12;
            sum += texture2D(uTex, vUv - vec2(stepUv.x, 0.0)) * 0.12;
            sum += texture2D(uTex, vUv + vec2(0.0, stepUv.y)) * 0.12;
            sum += texture2D(uTex, vUv - vec2(0.0, stepUv.y)) * 0.12;
            sum += texture2D(uTex, vUv + vec2(stepUv.x, stepUv.y)) * 0.075;
            sum += texture2D(uTex, vUv + vec2(-stepUv.x, stepUv.y)) * 0.075;
            sum += texture2D(uTex, vUv + vec2(stepUv.x, -stepUv.y)) * 0.075;
            sum += texture2D(uTex, vUv + vec2(-stepUv.x, -stepUv.y)) * 0.075;
            gl_FragColor = vec4(sum.rgb, 1.0);
          } else if (uFilterMode == 2) {
            // Noir (high-contrast monochrome)
            float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
            float contrast = 1.0 + uIntensity * 0.55;
            float n = clamp((luma - 0.5) * contrast + 0.5, 0.0, 1.0);
            gl_FragColor = vec4(vec3(n), 1.0);
          } else if (uFilterMode == 3) {
            // Sepia tone
            vec3 sep = vec3(
              dot(c.rgb, vec3(0.393, 0.769, 0.189)),
              dot(c.rgb, vec3(0.349, 0.686, 0.168)),
              dot(c.rgb, vec3(0.272, 0.534, 0.131))
            );
            gl_FragColor = vec4(mix(c.rgb, clamp(sep, 0.0, 1.0), uIntensity), 1.0);
          } else if (uFilterMode == 4) {
            // Pixelate
            vec2 block = uTexelSize * max(6.0, uIntensity * 26.0);
            vec2 pUv = floor(vUv / block) * block + block * 0.5;
            gl_FragColor = vec4(texture2D(uTex, pUv).rgb, 1.0);
          } else if (uFilterMode == 5) {
            // Vivid (saturation + contrast)
            float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
            vec3 sat = mix(vec3(luma), c.rgb, 1.0 + uIntensity * 0.9);
            vec3 outRgb = (sat - 0.5) * (1.0 + uIntensity * 0.25) + 0.5;
            gl_FragColor = vec4(clamp(outRgb, 0.0, 1.0), 1.0);
          } else if (uFilterMode == 6) {
            // Invert
            gl_FragColor = vec4(1.0 - c.rgb, 1.0);
          } else {
            gl_FragColor = c;
          }
        }
      """
    }
  }
}
