package com.andirayka.videoprep.module

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

// Mirrors types.ts, where the fields are explained.

class TrimRecord : Record {
  @Field val startMs: Double = 0.0
  @Field val endMs: Double = 0.0
}

class EncodeRecord : Record {
  @Field val width: Int = 0
  @Field val height: Int = 0
  @Field val videoBitrate: Int = 0
  @Field val audioBitrate: Int? = null
}

class ExportRequest : Record {
  @Field val uri: String = ""
  @Field val trim: TrimRecord = TrimRecord()
  @Field val maxBytes: Double = 0.0
  @Field val estimatedBytes: Double = 0.0
  @Field val copy: Boolean = false
  @Field val encode: EncodeRecord? = null
}

data class AudioInfo(val mime: String, val bitrate: Int?)

data class VideoInfo(
  val uri: String,
  val name: String,
  val sizeBytes: Long,
  val durationMs: Double,
  val storedWidth: Int,
  val storedHeight: Int,
  val rotation: Int,
  val frameCount: Int?,
  val videoMime: String,
  val videoBitrate: Int?,
  val hdr: Boolean,
  val audio: AudioInfo?,
) {
  fun toMap() = mapOf(
    "uri" to uri,
    "name" to name,
    "sizeBytes" to sizeBytes.toDouble(),
    "durationMs" to durationMs,
    "storedWidth" to storedWidth,
    "storedHeight" to storedHeight,
    "rotation" to rotation,
    "frameCount" to frameCount,
    "videoMime" to videoMime,
    "videoBitrate" to videoBitrate,
    "hdr" to hdr,
    "audio" to audio?.let { mapOf("mime" to it.mime, "bitrate" to it.bitrate) },
  )
}

sealed interface ExportState {
  data object Idle : ExportState
  data class Running(val sourceName: String, val progress: Double?, val pass: Int) : ExportState
  data class Done(val result: VideoInfo, val source: VideoInfo?, val videoStream: String?) : ExportState
  data class Failed(val code: ErrorCode, val detail: String) : ExportState
  data object Cancelled : ExportState
  data class Interrupted(val sourceName: String) : ExportState

  fun toMap(): Map<String, Any?> = when (this) {
    Idle -> mapOf("status" to "idle")
    is Running -> mapOf("status" to "running", "sourceName" to sourceName, "progress" to progress, "pass" to pass)
    is Done -> mapOf(
      "status" to "done",
      "result" to result.toMap(),
      "source" to source?.toMap(),
      "videoStream" to videoStream,
    )
    is Failed -> mapOf("status" to "failed", "code" to code.name.lowercase(), "detail" to detail)
    Cancelled -> mapOf("status" to "cancelled")
    is Interrupted -> mapOf("status" to "interrupted", "sourceName" to sourceName)
  }
}
