import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'core/constants.dart';
import 'core/theme.dart';
import 'db/database_helper.dart';
import 'features/home/home_screen.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  BistroDatabase.ensureFfiInitialized();
  runApp(const ProviderScope(child: BistroApp()));
}

class BistroApp extends StatelessWidget {
  const BistroApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: BistroConstants.appName,
      debugShowCheckedModeBanner: false,
      theme: BistroTheme.light(),
      darkTheme: BistroTheme.light(),
      themeMode: ThemeMode.light,
      home: const HomeScreen(),
    );
  }
}
