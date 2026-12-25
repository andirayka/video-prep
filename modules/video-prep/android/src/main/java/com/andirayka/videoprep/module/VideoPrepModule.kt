package com.andirayka.videoprep.module

import android.content.Context
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class VideoPrepModule : Module() {
  private val context: Context
    get() = appContext.reactContext!!.applicationContext
  private val reader by lazy { VideoReader(context) }
  private val sendState = { state: ExportState -> sendEvent("onState", state.toMap()) }

  override fun definition() = ModuleDefinition {
    Name("VideoPrep")
    Events("onState")

    OnCreate { Exports.onState = sendState }
    OnDestroy { if (Exports.onState === sendState) Exports.onState = null }

    AsyncFunction("inspect") { uri: String ->
      val source = Uri.parse(uri)
      try {
        // Keeps access after the screen is gone, so an export can go on and a restart can compare.
        context.contentResolver.takePersistableUriPermission(source, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (error: SecurityException) {
        // This provider only lends the file for now. That is enough while the app is open.
      }
      reader.read(source).toMap()
    }

    AsyncFunction("keyFrameBefore") { uri: String, atMs: Double -> reader.keyFrameBefore(Uri.parse(uri), atMs) }

    AsyncFunction("thumbnails") { uri: String, count: Int, heightPx: Int ->
      reader.thumbnails(Uri.parse(uri), count, heightPx)
    }

    // Exports lives on the main thread, and must answer while thumbnails are being made.
    AsyncFunction("startExport") { request: ExportRequest -> Exports.begin(context, request) }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelExport") { Exports.cancel(context) }.runOnQueue(Queues.MAIN)
    AsyncFunction("getState") {
      Exports.recover(context)
      Exports.state.toMap()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("dismiss") { Exports.forget(context) }.runOnQueue(Queues.MAIN)
  }
}
