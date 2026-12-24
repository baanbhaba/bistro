package com.bistro.app

import android.content.ContentValues
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

class MainActivity : FlutterActivity() {
    private val channelName = "bistro/documents"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "ensureReadme" -> {
                        val fileName = call.argument<String>("fileName") ?: "README.txt"
                        val content = call.argument<String>("content") ?: ""
                        try {
                            savePublicDocument(
                                relativeSubdir = "Documents/Bistro",
                                fileName = fileName,
                                mimeType = "text/plain",
                                bytes = content.toByteArray(Charsets.UTF_8),
                                skipIfExists = true
                            )
                            result.success(null)
                        } catch (e: Exception) {
                            result.error("DOCS_ERR", e.message, null)
                        }
                    }
                    "saveToDocuments" -> {
                        val subfolder = call.argument<String>("subfolder") ?: "exports"
                        val fileName = call.argument<String>("fileName") ?: "export.bin"
                        val mimeType = call.argument<String>("mimeType") ?: "application/octet-stream"
                        val bytes = call.argument<ByteArray>("bytes") ?: ByteArray(0)
                        try {
                            val saved = savePublicDocument(
                                relativeSubdir = "Documents/Bistro/$subfolder",
                                fileName = fileName,
                                mimeType = mimeType,
                                bytes = bytes,
                                skipIfExists = false
                            )
                            result.success(saved)
                        } catch (e: Exception) {
                            result.error("DOCS_ERR", e.message, null)
                        }
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun savePublicDocument(
        relativeSubdir: String,
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
        skipIfExists: Boolean
    ): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = applicationContext.contentResolver
            val collection = MediaStore.Files.getContentUri("external")

            if (skipIfExists) {
                val projection = arrayOf(MediaStore.MediaColumns._ID)
                val selection =
                    "${MediaStore.MediaColumns.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.DISPLAY_NAME}=?"
                val selectionArgs = arrayOf("$relativeSubdir/", fileName)
                resolver.query(collection, projection, selection, selectionArgs, null)
                    ?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            return "$relativeSubdir/$fileName"
                        }
                    }
            }

            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, relativeSubdir)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(collection, values)
                ?: throw IllegalStateException("Failed to create MediaStore entry.")
            resolver.openOutputStream(uri)?.use { stream ->
                stream.write(bytes)
                stream.flush()
            }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return uri.toString()
        } else {
            @Suppress("DEPRECATION")
            val docsRoot = Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOCUMENTS
            )
            val sub = relativeSubdir.removePrefix("Documents/")
            val targetDir = File(docsRoot, sub)
            if (!targetDir.exists()) targetDir.mkdirs()
            val targetFile = File(targetDir, fileName)
            if (skipIfExists && targetFile.exists()) {
                return targetFile.absolutePath
            }
            targetFile.writeBytes(bytes)
            return targetFile.absolutePath
        }
    }
}
