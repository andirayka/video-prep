@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.andirayka.videoprep.module

import android.content.Context
import android.content.res.AssetFileDescriptor
import android.graphics.Bitmap
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import androidx.media3.common.util.MediaFormatUtil
import androidx.media3.inspector.MediaExtractorCompat
import java.io.File
import java.io.IOException

/** Reads facts from video files. Originals and results go through the same code. */
class VideoReader(private val context: Context) {
  private fun open(uri: Uri): AssetFileDescriptor = try {
    context.contentResolver.openAssetFileDescriptor(uri, "r") ?: throw IOException("No file behind $uri")
  } catch (error: Exception) {
    // Providers report a deleted file in different ways, including IllegalArgumentException.
    throw VideoPrepException(ErrorCode.SOURCE_MISSING, "Cannot open the video", error)
  }

  fun opens(uri: Uri) = try {
    open(uri).close()
    true
  } catch (error: VideoPrepException) {
    false
  }

  private fun <T> withExtractor(uri: Uri, block: (MediaExtractor, AssetFileDescriptor) -> T): T = open(uri).use { file ->
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(file)
      block(extractor, file)
    } catch (error: IOException) {
      throw VideoPrepException(ErrorCode.SOURCE_UNREADABLE, "Not a readable video", error)
    } finally {
      extractor.release()
    }
  }

  private fun <T> withRetriever(uri: Uri, block: (MediaMetadataRetriever) -> T): T = open(uri).use { file ->
    val retriever = MediaMetadataRetriever()
    try {
      if (file.declaredLength < 0) retriever.setDataSource(file.fileDescriptor)
      else retriever.setDataSource(file.fileDescriptor, file.startOffset, file.declaredLength)
      block(retriever)
    } catch (error: RuntimeException) {
      throw VideoPrepException(ErrorCode.SOURCE_UNREADABLE, "Not a readable video", error)
    } finally {
      retriever.release()
    }
  }

  private fun MediaExtractor.track(kind: String): Pair<Int, MediaFormat>? = (0 until trackCount)
    .map { it to getTrackFormat(it) }
    .firstOrNull { (_, format) -> format.getString(MediaFormat.KEY_MIME)?.startsWith(kind) == true }

  private fun MediaFormat.int(key: String) = if (containsKey(key)) getInteger(key) else null

  fun read(uri: Uri): VideoInfo = withExtractor(uri) { extractor, file ->
    val (_, video) = extractor.track("video/")
      ?: throw if (extractor.trackCount == 0) VideoPrepException(ErrorCode.SOURCE_UNREADABLE, "No tracks")
      else VideoPrepException(ErrorCode.NO_VIDEO, "No video track")
    val audio = extractor.track("audio/")?.second
    val (durationMs, frames) = withRetriever(uri) { retriever ->
      retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toDoubleOrNull() to
        retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)?.toIntOrNull()
    }
    if (durationMs == null || durationMs <= 0) throw VideoPrepException(ErrorCode.SOURCE_UNREADABLE, "No duration")
    val transfer = video.int(MediaFormat.KEY_COLOR_TRANSFER)
    VideoInfo(
      uri = uri.toString(),
      name = name(uri),
      sizeBytes = if (file.length >= 0) file.length else file.parcelFileDescriptor.statSize,
      durationMs = durationMs,
      storedWidth = video.getInteger(MediaFormat.KEY_WIDTH),
      storedHeight = video.getInteger(MediaFormat.KEY_HEIGHT),
      pixelRatio = pixelRatio(uri),
      rotation = video.int(MediaFormat.KEY_ROTATION) ?: 0,
      frameCount = frames,
      videoMime = video.getString(MediaFormat.KEY_MIME)!!,
      hdr = transfer == MediaFormat.COLOR_TRANSFER_ST2084 || transfer == MediaFormat.COLOR_TRANSFER_HLG,
      audio = audio?.let {
        AudioInfo(it.getString(MediaFormat.KEY_MIME)!!, it.int(MediaFormat.KEY_BIT_RATE)?.takeIf { rate -> rate > 0 })
      },
    )
  }

  /**
   * Media3's own answer, because Media3 converts every video whose pixels are not square.
   * Android's extractor does not read this from MP4 files before Android 12.
   */
  private fun pixelRatio(uri: Uri): Double {
    val extractor = MediaExtractorCompat(context)
    try {
      extractor.setDataSource(context, uri, null)
      val video = (0 until extractor.trackCount).map(extractor::getTrackFormat)
        .firstOrNull { it.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true }
      return video?.getFloat(MediaFormatUtil.KEY_PIXEL_WIDTH_HEIGHT_RATIO_FLOAT)?.toDouble() ?: 1.0
    } finally {
      extractor.release()
    }
  }

  fun name(uri: Uri): String {
    if (uri.scheme == "file") return File(uri.path!!).name
    val shown = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
    return shown ?: "video.mp4"
  }

  fun keyFrameBefore(uri: Uri, atMs: Double): Double = withExtractor(uri) { extractor, _ ->
    val (index, _) = extractor.track("video/") ?: throw VideoPrepException(ErrorCode.NO_VIDEO, "No video track")
    extractor.selectTrack(index)
    extractor.seekTo(Math.round(atMs * 1000), MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
    extractor.sampleTime.coerceAtLeast(0) / 1000.0
  }

  /** Can the last key frame before this time still be read? Not in a file whose data stops earlier. */
  fun readsTo(uri: Uri, endMs: Double): Boolean = try {
    withExtractor(uri) { extractor, _ ->
      val (index, _) = extractor.track("video/") ?: return@withExtractor false
      extractor.selectTrack(index)
      extractor.seekTo(Math.round(endMs * 1000), MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      extractor.sampleTime >= 0
    }
  } catch (error: VideoPrepException) {
    false
  }

  fun thumbnails(uri: Uri, count: Int, heightPx: Int): List<String?> = withRetriever(uri) { retriever ->
    val folder = File(context.cacheDir, "thumbnails").apply {
      deleteRecursively()
      mkdirs()
    }
    // A new name each time, because the image cache on the JavaScript side goes by URI.
    val batch = System.nanoTime()
    val durationUs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong() * 1000
    (0 until count).map { i ->
      val atUs = durationUs * (2 * i + 1) / (2 * count)
      // Fits inside the box and keeps the shape.
      val frame = retriever.getScaledFrameAtTime(
        atUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, heightPx * 4, heightPx,
      ) ?: return@map null
      val file = File(folder, "$batch-$i.jpg")
      file.outputStream().use { frame.compress(Bitmap.CompressFormat.JPEG, 80, it) }
      frame.recycle()
      Uri.fromFile(file).toString()
    }
  }
}
