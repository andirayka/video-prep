package com.andirayka.videoprep.module

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import java.io.File

const val TAG = "VideoPrep"

/** One export. It writes to [partial], which becomes [output] only when it is complete. */
class Job(val request: ExportRequest, val sourceName: String, val output: File) {
  val source: Uri = Uri.parse(request.uri)
  val partial = File(output.path + PARTIAL)
}

private const val PARTIAL = ".part"

/**
 * The one export of this process and what became of the last one. It outlives the screen and the
 * React tree. Everything here runs on the main thread, so there is no locking.
 *
 * The journal is written before the first byte and names the output. After a process death it
 * tells a finished export (the output exists) from an interrupted one (it does not).
 */
object Exports {
  var onState: ((ExportState) -> Unit)? = null
  var state: ExportState = ExportState.Idle
    private set
  var job: Job? = null
    private set
  private var recovered = false

  private fun folder(context: Context) =
    (context.getExternalFilesDir("exports") ?: File(context.filesDir, "exports")).apply { mkdirs() }

  private fun journal(context: Context) = context.getSharedPreferences("export", Context.MODE_PRIVATE)

  fun set(next: ExportState) {
    state = next
    onState?.invoke(next)
  }

  /** Once per process, before anything else: clean up after the previous one. */
  fun recover(context: Context) {
    if (recovered) return
    recovered = true
    folder(context).listFiles { file -> file.name.endsWith(PARTIAL) }?.forEach {
      Log.i(TAG, "deleted partial ${it.name}: ${it.delete()}")
    }
    val output = File(journal(context).getString("output", null) ?: return)
    val source = Uri.parse(journal(context).getString("source", ""))
    val reader = VideoReader(context)
    state = if (output.exists()) {
      try {
        ExportState.Done(reader.read(Uri.fromFile(output)), runCatching { reader.read(source) }.getOrNull(), null)
      } catch (error: VideoPrepException) {
        ExportState.Failed(error.error, error.message ?: "")
      }
    } else {
      ExportState.Interrupted(journal(context).getString("name", null) ?: output.name)
    }
  }

  fun begin(context: Context, request: ExportRequest) {
    recover(context)
    if (job != null) throw VideoPrepException(ErrorCode.BUSY, "An export is already running")
    val name = try {
      VideoReader(context).name(Uri.parse(request.uri))
    } catch (error: RuntimeException) {
      throw VideoPrepException(ErrorCode.SOURCE_MISSING, "Cannot open the video", error)
    }
    val next = Job(request, name, freeName(folder(context), name))
    // commit, not apply: this has to be on disk before the partial file is.
    journal(context).edit()
      .putString("output", next.output.path).putString("source", request.uri).putString("name", name)
      .commit()
    job = next
    set(ExportState.Running(name, null, 1))
    try {
      context.startForegroundService(Intent(context, ExportService::class.java))
    } catch (error: RuntimeException) {
      job = null
      forget(context)
      throw VideoPrepException(ErrorCode.NOT_ALLOWED, "Android refused the foreground service", error)
    }
  }

  private fun freeName(folder: File, sourceName: String): File {
    // 60 characters of up to 3 bytes each: a file name can hold 255 bytes.
    val base = sourceName.substringBeforeLast('.').replace(Regex("[^\\p{L}\\p{N} _-]"), "_").take(60).ifBlank { "video" }
    return generateSequence(1) { it + 1 }
      .map { File(folder, if (it == 1) "$base-small.mp4" else "$base-small-$it.mp4") }
      .first { !it.exists() }
  }

  fun cancel(context: Context) {
    if (job == null) return
    ExportService.current?.release()
    fail(context, ExportState.Cancelled)
    ExportService.current?.stop()
  }

  /** Gives the finished file its final name. A rename within one folder is a single step. */
  fun complete(context: Context, result: VideoInfo, source: VideoInfo, videoStream: String) {
    val done = job ?: return
    if (!done.partial.renameTo(done.output)) {
      fail(context, ExportState.Failed(ErrorCode.FAILED, "Could not rename the finished file"))
      return
    }
    job = null
    set(
      ExportState.Done(
        result.copy(uri = Uri.fromFile(done.output).toString(), name = done.output.name),
        source,
        videoStream,
      ),
    )
  }

  /** Ends the export without a result: no file, no journal. */
  fun fail(context: Context, outcome: ExportState) {
    job?.partial?.delete()
    job = null
    journal(context).edit().clear().commit()
    Log.i(TAG, "ended: $outcome")
    set(outcome)
  }

  fun forget(context: Context) {
    if (job != null) return
    journal(context).edit().clear().commit()
    set(ExportState.Idle)
  }
}
