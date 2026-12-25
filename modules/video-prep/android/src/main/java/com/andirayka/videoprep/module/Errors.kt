@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.andirayka.videoprep.module

import android.system.ErrnoException
import android.system.OsConstants
import androidx.media3.common.PlaybackException
import androidx.media3.transformer.ExportException
import expo.modules.kotlin.exception.CodedException
import java.io.FileNotFoundException

/** The closed set that JavaScript knows, in lower case. A unit test compares it with types.ts. */
enum class ErrorCode {
  BUSY, SOURCE_MISSING, SOURCE_UNREADABLE, NO_VIDEO, UNSUPPORTED_CODEC, HDR_UNSUPPORTED,
  NO_SPACE, OVER_TARGET, TIME_LIMIT, NOT_ALLOWED, FAILED
}

class VideoPrepException(val error: ErrorCode, message: String, cause: Throwable? = null) :
  CodedException(error.name.lowercase(), message, cause)

private fun Throwable.causes() = generateSequence(this) { it.cause }.take(20)

/**
 * Turns any failure of an export into one code. The order matters: a full disk and a vanished
 * file both surface as several different Media3 errors, so the specific facts are checked first.
 */
fun errorCodeOf(
  error: Throwable,
  hdr: Boolean,
  sourceStillOpens: () -> Boolean,
  sourceIsWhole: () -> Boolean,
  diskIsFull: () -> Boolean,
): ErrorCode {
  val causes = error.causes().toList()
  causes.filterIsInstance<VideoPrepException>().firstOrNull()?.let { return it.error }
  if (causes.any { it is ErrnoException && it.errno == OsConstants.ENOSPC || it.message?.contains("ENOSPC") == true }) {
    return ErrorCode.NO_SPACE
  }
  val export = causes.filterIsInstance<ExportException>().firstOrNull()
    ?: return if (causes.any { it is FileNotFoundException || it is SecurityException }) ErrorCode.SOURCE_MISSING else ErrorCode.FAILED
  val playback = causes.filterIsInstance<PlaybackException>().firstOrNull()
  return when (export.errorCode) {
    ExportException.ERROR_CODE_IO_FILE_NOT_FOUND,
    ExportException.ERROR_CODE_IO_NO_PERMISSION,
    -> ErrorCode.SOURCE_MISSING

    ExportException.ERROR_CODE_IO_UNSPECIFIED,
    ExportException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE,
    ExportException.ERROR_CODE_DECODING_FAILED,
    -> if (sourceStillOpens()) ErrorCode.SOURCE_UNREADABLE else ErrorCode.SOURCE_MISSING

    ExportException.ERROR_CODE_DECODER_INIT_FAILED,
    ExportException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
    ExportException.ERROR_CODE_ENCODER_INIT_FAILED,
    ExportException.ERROR_CODE_ENCODING_FORMAT_UNSUPPORTED,
    -> if (hdr) ErrorCode.HDR_UNSUPPORTED else ErrorCode.UNSUPPORTED_CODEC

    // When the data stops half way, Media3 sees no error. It waits for more, and gives up after 25 s.
    ExportException.ERROR_CODE_MUXING_TIMEOUT -> when {
      !sourceStillOpens() -> ErrorCode.SOURCE_MISSING
      !sourceIsWhole() -> ErrorCode.SOURCE_UNREADABLE
      else -> ErrorCode.FAILED
    }

    // A failed write reaches us as text only, without an error number, so ask the disk itself.
    ExportException.ERROR_CODE_MUXING_FAILED -> if (diskIsFull()) ErrorCode.NO_SPACE else ErrorCode.FAILED

    // Tone mapping runs in the OpenGL step.
    ExportException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED -> if (hdr) ErrorCode.HDR_UNSUPPORTED else ErrorCode.FAILED

    // Media3 has no export code for a broken container. Its player error is inside.
    else -> when (playback?.errorCode) {
      PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
      PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
      -> ErrorCode.SOURCE_UNREADABLE
      else -> ErrorCode.FAILED
    }
  }
}
