@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.andirayka.videoprep.module

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.effect.Presentation
import androidx.media3.transformer.AudioEncoderSettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.InAppMp4Muxer
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.RandomAccessFile
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

private const val RUNNING_NOTIFICATION = 1
private const val DONE_NOTIFICATION = 2
private const val CANCEL = "cancel"
private const val POLL_MS = 250L
private const val SPARE_BYTES = 5_000_000L
private const val MAX_RUN_MS = 6 * 60 * 60 * 1000L

/** Runs [Exports.job] with Media3 Transformer while Android keeps the process alive. */
class ExportService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private val reader by lazy { VideoReader(this) }
  private val wakeLock by lazy {
    getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "videoprep:export")
  }
  private var transformer: Transformer? = null
  private var lastStartId = 0
  private var taken: Job? = null
  private var pass = 1
  private val holder = ProgressHolder()

  private val poll = object : Runnable {
    override fun run() {
      val job = Exports.job ?: return
      // Null while the finished file is checked. The last progress stays on screen.
      transformer?.let {
        val known = it.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE
        val next = ExportState.Running(job.sourceName, if (known) holder.progress / 100.0 else null, pass)
        if (next != Exports.state) {
          Exports.set(next)
          notifications().notify(RUNNING_NOTIFICATION, runningNotification(next))
        }
      }
      main.postDelayed(this, POLL_MS)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    current = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    lastStartId = startId
    if (intent?.action == CANCEL) {
      Exports.cancel(this)
      stop()
      return START_NOT_STICKY
    }
    // Always first: Android crashes an app that asks for a foreground service and does not show it.
    try {
      startForeground(RUNNING_NOTIFICATION, runningNotification(null), foregroundType())
    } catch (error: RuntimeException) {
      if (Exports.job != null) Exports.fail(this, ExportState.Failed(ErrorCode.NOT_ALLOWED, describe(error)))
      stopSelf(startId)
      return START_NOT_STICKY
    }
    val job = Exports.job
    if (job == null) {
      stop() // cancelled before the service came up
    } else if (job !== taken) {
      // After a quick cancel and a new start, two start commands can find the same job.
      taken = job
      prepare(job)
    }
    // Not sticky: a restarted process could not continue the file, only start over unasked.
    return START_NOT_STICKY
  }

  /** Android 15 has a type for exactly this work. Before that, local file processing is data sync. */
  private fun foregroundType() =
    if (Build.VERSION.SDK_INT >= 35) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING
    else ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC

  /** Android 15 and later: the 6 hours a day are used up. Not stopping now means a crash. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    release()
    if (Exports.job != null) Exports.fail(this, ExportState.Failed(ErrorCode.TIME_LIMIT, "Foreground service time limit"))
    stop()
  }

  /** Reads the source again, because it may have changed since the user picked it. */
  private fun prepare(job: Job) {
    wakeLock.acquire(MAX_RUN_MS)
    notifications().cancel(DONE_NOTIFICATION)
    background(job, hdr = false, work = {
      val source = reader.read(job.source)
      val needed = (job.request.estimatedBytes * 1.1).toLong() + SPARE_BYTES
      val free = job.partial.parentFile!!.usableSpace
      if (free < needed) throw VideoPrepException(ErrorCode.NO_SPACE, "Needs $needed bytes, $free free")
      source
    }) { source ->
      pass = 1
      run(job, source, job.request.copy, job.request.encode?.videoBitrate)
      main.post(poll)
    }
  }

  /** [pixels] is the share of the planned number of pixels to keep. */
  private fun run(job: Job, source: VideoInfo, copy: Boolean, videoBitrate: Int?, pixels: Double = 1.0) {
    val started = Transformer.Builder(this)
      // The default reserves 400 KB at the start of the file so that it can play while it downloads.
      // That is a large part of a small target, and we send whole files.
      .setMuxerFactory(InAppMp4Muxer.Factory().setAttemptStreamableOutputEnabled(false))
      .addListener(object : Transformer.Listener {
        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
          // Media3 still reports an export that was cancelled while it closed the file.
          if (Exports.job !== job) return
          transformer = null
          check(job, source, copy, videoBitrate, exportResult.averageVideoBitrate)
        }

        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
          if (Exports.job !== job) return
          transformer = null
          failed(job, exportException, source.hdr)
        }
      })
    if (!copy) {
      val encode = job.request.encode!!
      started.setVideoMimeType(MimeTypes.VIDEO_H264)
      val encoders = DefaultEncoderFactory.Builder(this)
        .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(videoBitrate!!).build())
      encode.audioBitrate?.let {
        started.setAudioMimeType(MimeTypes.AUDIO_AAC)
        encoders.setRequestedAudioEncoderSettings(AudioEncoderSettings.Builder().setBitrate(it).build())
      }
      started.setEncoderFactory(encoders.build())
    }
    try {
      transformer = started.build().also { it.start(composition(job, source, copy, pixels), job.partial.path) }
    } catch (error: RuntimeException) {
      failed(job, error, source.hdr)
    }
  }

  private fun composition(job: Job, source: VideoInfo, copy: Boolean, pixels: Double): Composition {
    val trim = job.request.trim
    val clip = MediaItem.ClippingConfiguration.Builder()
      // Microseconds: a key frame time rounded to milliseconds can land just before the key frame,
      // and Media3 would then go back to the one before it.
      .setStartPositionUs(Math.round(trim.startMs * 1000))
      // The planner has checked this. Without it, Media3 encodes every trim that does not start at 0.
      .setStartsAtKeyFrame(copy)
    if (trim.endMs < source.durationMs) clip.setEndPositionUs(Math.round(trim.endMs * 1000))
    val item = EditedMediaItem.Builder(
      MediaItem.Builder().setUri(job.source).setClippingConfiguration(clip.build()).build(),
    )
    if (!copy) {
      val encode = job.request.encode!!
      fun side(planned: Int) = if (pixels == 1.0) planned else max(2, (planned * sqrt(pixels) / 2).roundToInt() * 2)
      // Effects see upright frames, so these are the sides the viewer sees.
      val resize = Presentation.createForWidthAndHeight(side(encode.width), side(encode.height), Presentation.LAYOUT_STRETCH_TO_FIT)
      item.setEffects(Effects(emptyList(), listOf(resize)))
    }
    val items = listOf(item.build())
    val sequence = if (source.audio == null) EditedMediaItemSequence.withVideoFrom(items)
    else EditedMediaItemSequence.withAudioAndVideoFrom(items)
    val composition = Composition.Builder(sequence)
    // H.264 has no HDR profile that players agree on. OpenGL maps the colours to standard range.
    if (!copy && source.hdr) composition.setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
    return composition.build()
  }

  /** Judges the finished file by reading it, not by what Media3 reports. */
  private fun check(job: Job, source: VideoInfo, copy: Boolean, videoBitrate: Int?, madeBitrate: Int) {
    background(job, source.hdr, work = {
      // Read only: "rw" would make the file again if a cancel has just deleted it.
      RandomAccessFile(job.partial, "r").use { it.fd.sync() }
      val result = reader.read(Uri.fromFile(job.partial))
      val wanted = job.request.trim.endMs - job.request.trim.startMs
      if (result.durationMs < wanted - max(500.0, wanted * 0.02)) {
        val code = if (reader.opens(job.source)) ErrorCode.SOURCE_UNREADABLE else ErrorCode.SOURCE_MISSING
        throw VideoPrepException(code, "Only ${result.durationMs} of $wanted ms could be read")
      }
      result
    }) { result ->
      Log.i(TAG, "pass $pass: ${result.sizeBytes} bytes, limit ${job.request.maxBytes.toLong()}, copy $copy")
      val encode = job.request.encode
      when {
        result.sizeBytes <= job.request.maxBytes -> {
          release()
          Exports.complete(this, result, source, if (copy) "copied" else "encoded")
          val done = Exports.state as? ExportState.Done // not when the last rename failed
          if (done != null && inBackground()) notifications().notify(DONE_NOTIFICATION, doneNotification(done.result.name))
          stop()
        }
        // One corrected encode. After a copy, the planned encode comes first.
        encode != null && pass < (if (job.request.copy) 3 else 2) -> {
          pass++
          if (copy) run(job, source, copy = false, videoBitrate = encode.videoBitrate)
          else {
            // Only the picture can shrink, so sound and index come off first. Then aim a little lower.
            // A single frame has no bitrate; the picture is then nearly the whole file.
            val videoBytes = if (madeBitrate > 0) madeBitrate * result.durationMs / 8000 else result.sizeBytes.toDouble()
            val room = job.request.maxBytes - (result.sizeBytes - videoBytes)
            // Below a quarter it would be a thumbnail; then it is better to fail as over the target.
            val share = (room / videoBytes * 0.92).coerceIn(0.25, 1.0)
            // An encoder at its lowest quality ignores a lower bitrate, so the picture shrinks as well.
            run(job, source, copy = false, videoBitrate = max(1, (videoBitrate!! * share).toInt()), pixels = share)
          }
        }
        else -> failed(
          job,
          VideoPrepException(ErrorCode.OVER_TARGET, "${result.sizeBytes} bytes, limit ${job.request.maxBytes.toLong()}"),
          source.hdr,
        )
      }
    }
  }

  /** Does file work off the main thread. The result is dropped if the export ended meanwhile. */
  private fun <T> background(job: Job, hdr: Boolean, work: () -> T, then: (T) -> Unit) {
    worker.execute {
      val outcome = runCatching(work)
      main.post {
        if (Exports.job === job) outcome.fold(then) { failed(job, it, hdr) }
      }
    }
  }

  private fun failed(job: Job, error: Throwable, hdr: Boolean) {
    if (Exports.job !== job) return
    Log.w(TAG, "export failed", error)
    release()
    val code = errorCodeOf(
      error,
      hdr,
      sourceStillOpens = { reader.opens(job.source) },
      sourceIsWhole = { reader.readsTo(job.source, job.request.trim.endMs) },
      diskIsFull = { job.partial.parentFile!!.usableSpace < SPARE_BYTES },
    )
    Exports.fail(this, ExportState.Failed(code, describe(error)))
    stop()
  }

  private fun describe(error: Throwable) =
    generateSequence(error) { it.cause }.take(5).joinToString(" < ") {
      val code = (it as? ExportException)?.errorCodeName?.let { name -> " $name" } ?: ""
      "${it.javaClass.simpleName}$code: ${it.message}"
    }

  /** Stops Media3. It does not delete its output; [Exports] does. */
  fun release() {
    main.removeCallbacks(poll)
    try {
      transformer?.cancel()
    } catch (error: RuntimeException) {
      // A codec that fails while it is released. The export must still get its end.
      Log.w(TAG, "cancel failed", error)
    }
    transformer = null
  }

  fun stop() {
    if (Exports.job != null) return
    if (wakeLock.isHeld) wakeLock.release()
    stopForeground(STOP_FOREGROUND_REMOVE)
    // With the id, a start that is already on its way keeps the service.
    stopSelf(lastStartId)
  }

  override fun onDestroy() {
    release()
    // A newer job belongs to the next instance of this service.
    val job = Exports.job
    if (job != null && job === taken) Exports.fail(this, ExportState.Failed(ErrorCode.FAILED, "The service was stopped"))
    if (wakeLock.isHeld) wakeLock.release()
    worker.shutdown()
    if (current === this) current = null
    super.onDestroy()
  }

  private fun inBackground(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance > ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun notifications() = getSystemService(NotificationManager::class.java)

  private fun runningNotification(state: ExportState.Running?): Notification {
    val percent = state?.progress?.let { (it * 100).toInt() }
    val cancel = PendingIntent.getService(
      this, 0, Intent(this, ExportService::class.java).setAction(CANCEL), PendingIntent.FLAG_IMMUTABLE,
    )
    return builder("Preparing your video")
      .setContentText(if (state != null && state.pass > 1) "Trying again, to get it small enough" else state?.sourceName)
      .setProgress(100, percent ?: 0, percent == null)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .addAction(Notification.Action.Builder(null, "Cancel", cancel).build())
      .build()
  }

  private fun doneNotification(name: String) =
    builder("Your video is ready").setContentText(name).setAutoCancel(true).build()

  private fun builder(title: String): Notification.Builder {
    notifications().createNotificationChannel(
      NotificationChannel("export", "Video export", NotificationManager.IMPORTANCE_LOW),
    )
    val open = packageManager.getLaunchIntentForPackage(packageName)
    return Notification.Builder(this, "export")
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle(title)
      .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
  }

  companion object {
    var current: ExportService? = null
      private set
  }
}
