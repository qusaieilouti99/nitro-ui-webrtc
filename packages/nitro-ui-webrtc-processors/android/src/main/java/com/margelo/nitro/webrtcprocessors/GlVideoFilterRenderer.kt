package com.margelo.nitro.webrtcprocessors

import android.graphics.Matrix
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLES30
import org.webrtc.GlShader
import org.webrtc.GlTextureFrameBuffer
import org.webrtc.GlUtil
import org.webrtc.RendererCommon
import org.webrtc.TextureBufferImpl
import org.webrtc.VideoFrame
import java.nio.FloatBuffer
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Hardware-accelerated OpenGL ES 2.0/3.0 video filter renderer running directly on WebRTC's
 * `SurfaceTextureHelper` EGL thread. Uses a 6-slot ref-tracked FBO pool with per-slot GLES 3.0
 * `glFenceSync` + `glFlush()` pipelining (awaited only on slot reuse 6 frames later, falling back
 * to `glFlush()` on GLES 2.0) so MediaCodec and `<RTCVideoView>` never stall the GPU pipeline or
 * read an overwritten texture.
 */
internal class GlVideoFilterRenderer {
  private class FboSlot {
    val fbo = GlTextureFrameBuffer(GLES20.GL_RGBA)
    val inUse = AtomicBoolean(false)
    @Volatile var fenceSync: Long = 0L
  }

  private class CompiledShader(val shader: GlShader) {
    val uTexMatrix: Int = shader.getUniformLocation("uTexMatrix")
    val uFilterMode: Int = shader.getUniformLocation("uFilterMode")
    val uIntensity: Int = shader.getUniformLocation("uIntensity")
    val uTexelSize: Int = shader.getUniformLocation("uTexelSize")
    val uTex: Int = shader.getUniformLocation("uTex")
  }

  private val fboPool = Array(6) { FboSlot() }
  private var nextHint = 0
  private var released = false

  private var oesShader: CompiledShader? = null
  private var rgbShader: CompiledShader? = null
  private var gles3Checked = false
  private var gles3Supported = false

  private val identityMatrix = Matrix()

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

  private fun isGles3(): Boolean {
    if (!gles3Checked) {
      gles3Checked = true
      gles3Supported = try {
        val version = GLES20.glGetString(GLES20.GL_VERSION) ?: ""
        version.contains("OpenGL ES 3.")
      } catch (_: Throwable) {
        false
      }
    }
    return gles3Supported
  }

  private fun acquireFreeSlot(): FboSlot? {
    for (i in fboPool.indices) {
      val idx = (nextHint + i) % fboPool.size
      val candidate = fboPool[idx]
      if (candidate.inUse.compareAndSet(false, true)) {
        nextHint = (idx + 1) % fboPool.size
        return candidate
      }
    }
    return null
  }

  fun processTextureFrame(
    frame: VideoFrame,
    texBuffer: TextureBufferImpl,
    filter: VideoFilterType,
    intensity: Double
  ): VideoFrame? {
    if (released) return null
    val width = texBuffer.width
    val height = texBuffer.height
    if (width <= 0 || height <= 0) return null

    val isOes = texBuffer.type == VideoFrame.TextureBuffer.Type.OES
    val compiled = ensureShader(isOes) ?: return null
    val slot = acquireFreeSlot() ?: return null

    try {
      // Wait only on this specific slot's prior fence (from ~6 frames ago) before overwriting it.
      val priorSync = slot.fenceSync
      if (priorSync != 0L) {
        slot.fenceSync = 0L
        if (isGles3()) {
          try {
            GLES30.glClientWaitSync(priorSync, GLES30.GL_SYNC_FLUSH_COMMANDS_BIT, 50_000_000L)
            GLES30.glDeleteSync(priorSync)
          } catch (_: Throwable) {
          }
        }
      }

      val fbo = slot.fbo
      fbo.setSize(width, height)

      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo.frameBufferId)
      GLES20.glViewport(0, 0, width, height)
      GLES20.glDisable(GLES20.GL_BLEND)
      GLES20.glDisable(GLES20.GL_SCISSOR_TEST)

      compiled.shader.useProgram()
      val texMatrix = RendererCommon.convertMatrixFromAndroidGraphicsMatrix(texBuffer.transformMatrix)
      GLES20.glUniformMatrix4fv(compiled.uTexMatrix, 1, false, texMatrix, 0)
      GLES20.glUniform1i(compiled.uFilterMode, filter.value)
      GLES20.glUniform1f(compiled.uIntensity, intensity.toFloat())
      GLES20.glUniform2f(compiled.uTexelSize, 1f / width.toFloat(), 1f / height.toFloat())
      GLES20.glUniform1i(compiled.uTex, 0)

      compiled.shader.setVertexAttribArray("aPos", 2, fullRectVerts)
      compiled.shader.setVertexAttribArray("aTex", 2, fullRectTex)

      GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
      val texTarget = if (isOes) GLES11Ext.GL_TEXTURE_EXTERNAL_OES else GLES20.GL_TEXTURE_2D
      GLES20.glBindTexture(texTarget, texBuffer.textureId)

      GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)

      GLES20.glBindTexture(texTarget, 0)
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)

      // Zero-stall GPU pipelining: insert a per-slot fence and flush the command buffer
      // instead of calling glFinish().
      if (isGles3()) {
        try {
          slot.fenceSync = GLES30.glFenceSync(GLES30.GL_SYNC_GPU_COMMANDS_COMPLETE, 0)
        } catch (_: Throwable) {
          slot.fenceSync = 0L
        }
      }
      GLES20.glFlush()

      val outBuffer = TextureBufferImpl(
        width,
        height,
        VideoFrame.TextureBuffer.Type.RGB,
        fbo.textureId,
        identityMatrix,
        texBuffer.toI420Handler,
        texBuffer.yuvConverter,
        Runnable { slot.inUse.set(false) }
      )
      return VideoFrame(outBuffer, frame.rotation, frame.timestampNs)
    } catch (err: Throwable) {
      slot.inUse.set(false)
      throw err
    }
  }

  /**
   * Releases all FBO textures, sync objects, and GL shaders. Must be invoked on the same
   * `SurfaceTextureHelper` GL thread that ran `processTextureFrame`.
   */
  fun release() {
    if (released) return
    released = true
    for (slot in fboPool) {
      val sync = slot.fenceSync
      if (sync != 0L) {
        slot.fenceSync = 0L
        if (gles3Supported) {
          try {
            GLES30.glDeleteSync(sync)
          } catch (_: Throwable) {
          }
        }
      }
      try {
        slot.fbo.release()
      } catch (_: Throwable) {
      }
    }
    try {
      oesShader?.shader?.release()
    } catch (_: Throwable) {
    }
    oesShader = null
    try {
      rgbShader?.shader?.release()
    } catch (_: Throwable) {
    }
    rgbShader = null
  }

  private fun ensureShader(isOes: Boolean): CompiledShader? {
    return try {
      if (isOes) {
        oesShader ?: CompiledShader(GlShader(VERTEX_SHADER, buildFragmentShader(true))).also {
          oesShader = it
        }
      } else {
        rgbShader ?: CompiledShader(GlShader(VERTEX_SHADER, buildFragmentShader(false))).also {
          rgbShader = it
        }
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
            // Pixelate mosaic
            float block = max(4.0, 8.0 + uIntensity * 28.0);
            vec2 grid = uTexelSize * block;
            vec2 pUv = (floor(vUv / grid) + 0.5) * grid;
            gl_FragColor = vec4(texture2D(uTex, pUv).rgb, 1.0);
          } else if (uFilterMode == 5) {
            // Vivid saturation boost
            float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
            vec3 sat = mix(vec3(luma), c.rgb, 1.0 + uIntensity * 1.15);
            gl_FragColor = vec4(clamp(sat, 0.0, 1.0), 1.0);
          } else if (uFilterMode == 6) {
            // Invert colors
            gl_FragColor = vec4(mix(c.rgb, 1.0 - c.rgb, uIntensity), 1.0);
          } else {
            gl_FragColor = vec4(c.rgb, 1.0);
          }
        }
      """
    }
  }
}
