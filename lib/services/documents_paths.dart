import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import '../core/constants.dart';

/// Resolves and writes user-visible files under Documents/Bistro/{exports,closes,backups}/.
class DocumentsPathsService {
  DocumentsPathsService({String? overrideRootPath})
      : _overrideRootPath = overrideRootPath;

  static const MethodChannel _androidChannel = MethodChannel('bistro/documents');

  final String? _overrideRootPath;

  Future<Directory> resolveLocalRootDir() async {
    if (_overrideRootPath != null) {
      final dir = Directory(_overrideRootPath);
      if (!await dir.exists()) await dir.create(recursive: true);
      return dir;
    }

    if (Platform.isWindows) {
      final userProfile = Platform.environment['USERPROFILE'];
      if (userProfile != null && userProfile.isNotEmpty) {
        final dir = Directory(
          p.join(userProfile, 'Documents', BistroConstants.documentsRootFolder),
        );
        if (!await dir.exists()) await dir.create(recursive: true);
        return dir;
      }
    }

    final docs = await getApplicationDocumentsDirectory();
    final dir = Directory(p.join(docs.path, BistroConstants.documentsRootFolder));
    if (!await dir.exists()) await dir.create(recursive: true);
    return dir;
  }

  Future<void> ensureInitialized() async {
    final root = await resolveLocalRootDir();
    for (final sub in const [
      BistroConstants.exportsFolder,
      BistroConstants.closesFolder,
      BistroConstants.backupsFolder,
    ]) {
      final dir = Directory(p.join(root.path, sub));
      if (!await dir.exists()) {
        await dir.create(recursive: true);
      }
    }

    final readmeFile = File(p.join(root.path, BistroConstants.readmeFileName));
    if (!await readmeFile.exists()) {
      await readmeFile.writeAsString(BistroConstants.documentsReadmeText);
    }

    if (Platform.isAndroid && _overrideRootPath == null) {
      try {
        await _androidChannel.invokeMethod<void>('ensureReadme', {
          'fileName': BistroConstants.readmeFileName,
          'content': BistroConstants.documentsReadmeText,
        });
      } catch (_) {
        // Non-fatal if channel is unavailable in headless/test contexts.
      }
    }
  }

  Future<String> subfolderPath(String subfolder) async {
    await ensureInitialized();
    final root = await resolveLocalRootDir();
    return p.join(root.path, subfolder);
  }

  /// Writes bytes both to local Bistro directory (for reliable file open/share)
  /// and, on Android, mirrors to public MediaStore Documents/Bistro/<subfolder>.
  Future<String> writeBytes({
    required String subfolder,
    required String fileName,
    required Uint8List bytes,
    required String mimeType,
  }) async {
    await ensureInitialized();
    final root = await resolveLocalRootDir();
    final targetPath = p.join(root.path, subfolder, fileName);
    await File(targetPath).writeAsBytes(bytes, flush: true);

    if (Platform.isAndroid && _overrideRootPath == null) {
      try {
        await _androidChannel.invokeMethod<String>('saveToDocuments', {
          'subfolder': subfolder,
          'fileName': fileName,
          'mimeType': mimeType,
          'bytes': bytes,
        });
      } catch (_) {
        // Local file write still succeeded.
      }
    }
    return targetPath;
  }

  /// Returns a human-readable display path under Documents/Bistro/.
  String displayPath(String subfolder, String fileName) {
    if (Platform.isAndroid) {
      return 'Documents/${BistroConstants.documentsRootFolder}/$subfolder/$fileName';
    }
    return p.join(
      BistroConstants.documentsRootFolder,
      subfolder,
      fileName,
    );
  }
}
