/// Pure Dart FZF-style fuzzy search engine.
///
/// Supports:
/// - Space-separated AND tokens
/// - `!term` exclusion
/// - `^term` prefix anchor
/// - `term$` suffix anchor
/// - `'phrase` exact substring match
///
/// Ranking tiers (higher is better):
/// 4: exact whole-string match
/// 3: prefix match
/// 2: substring match
/// 1: ordered-subsequence fuzzy match
class FzfSearch {
  FzfSearch._();

  static final RegExp _digitsOnly = RegExp(r'^\d+$');

  static bool isNumericQuery(String query) {
    final trimmed = query.trim();
    return trimmed.isNotEmpty && _digitsOnly.hasMatch(trimmed);
  }

  /// Evaluates a single target string against a parsed query.
  /// Returns match tier (1..4) or null if the target does not match.
  static int? matchScore(String query, String target) {
    final tokens = _tokenize(query);
    if (tokens.isEmpty) return 4;
    final lowerTarget = target.toLowerCase();
    var worstPositiveTier = 4;

    for (final token in tokens) {
      if (token.negated) {
        if (token.term.isEmpty) continue;
        if (_matchPositive(token, lowerTarget) != null) {
          return null;
        }
      } else {
        final tier = _matchPositive(token, lowerTarget);
        if (tier == null) return null;
        if (tier < worstPositiveTier) {
          worstPositiveTier = tier;
        }
      }
    }
    return worstPositiveTier;
  }

  /// Ranks candidate items using FZF score, then 7d frequency desc, then label asc.
  static List<T> filterAndRank<T>({
    required String query,
    required List<T> items,
    required String Function(T item) labelOf,
    int Function(T item)? frequencyOf,
  }) {
    final trimmed = query.trim();
    if (trimmed.isEmpty) return List<T>.from(items);

    final tokens = _tokenize(trimmed);
    final hasPositive = tokens.any((t) => !t.negated && t.term.isNotEmpty);
    final scored = <(T item, int tier, int freq, String label)>[];

    for (final item in items) {
      final label = labelOf(item);
      final tier = matchScore(trimmed, label);
      if (tier == null) continue;
      if (!hasPositive && tokens.isNotEmpty) {
        // Only exclusion tokens: retain non-excluded items with base tier.
      }
      scored.add((item, tier, frequencyOf?.call(item) ?? 0, label.toLowerCase()));
    }

    scored.sort((a, b) {
      final tierCmp = b.$2.compareTo(a.$2);
      if (tierCmp != 0) return tierCmp;
      final freqCmp = b.$3.compareTo(a.$3);
      if (freqCmp != 0) return freqCmp;
      return a.$4.compareTo(b.$4);
    });

    return [for (final s in scored) s.$1];
  }

  /// Home search matcher across order number, table number, item names, and notes.
  /// Numeric-only queries boost table-number matches above item-name matches.
  static int? scoreHomeOrder({
    required String query,
    required String orderNumber,
    required String? tableNumber,
    required List<String> itemNames,
    required String? notes,
  }) {
    final trimmed = query.trim();
    if (trimmed.isEmpty) return 100;

    final tokens = _tokenize(trimmed);
    if (tokens.isEmpty) return 100;

    final numeric = isNumericQuery(trimmed);
    final combinedCandidates = <String>[
      orderNumber,
      if (tableNumber != null && tableNumber.trim().isNotEmpty) tableNumber,
      if (notes != null && notes.trim().isNotEmpty) notes,
      ...itemNames,
    ];

    // Check exclusions against all fields of the order.
    for (final token in tokens) {
      if (!token.negated || token.term.isEmpty) continue;
      for (final field in combinedCandidates) {
        if (_matchPositive(token, field.toLowerCase()) != null) {
          return null;
        }
      }
    }

    final positiveTokens =
        tokens.where((t) => !t.negated && t.term.isNotEmpty).toList();
    if (positiveTokens.isEmpty) return 100;

    // Every positive token must match at least one field on the order.
    var minTier = 4;
    var bestFieldWeight = 0;
    for (final token in positiveTokens) {
      int? bestTokenTier;
      int tokenFieldWeight = 0;

      void consider(String? text, int weight) {
        if (text == null || text.isEmpty) return;
        final tier = _matchPositive(token, text.toLowerCase());
        if (tier == null) return;
        if (bestTokenTier == null ||
            weight > tokenFieldWeight ||
            (weight == tokenFieldWeight && tier > bestTokenTier!)) {
          bestTokenTier = tier;
          tokenFieldWeight = weight;
        }
      }

      if (numeric) {
        consider(tableNumber, 400);
        consider(orderNumber, 300);
        consider(notes, 100);
        for (final name in itemNames) {
          consider(name, 50);
        }
      } else {
        consider(orderNumber, 300);
        consider(tableNumber, 250);
        for (final name in itemNames) {
          consider(name, 200);
        }
        consider(notes, 150);
      }

      if (bestTokenTier == null) return null;
      if (bestTokenTier! < minTier) minTier = bestTokenTier!;
      if (tokenFieldWeight > bestFieldWeight) {
        bestFieldWeight = tokenFieldWeight;
      }
    }

    return bestFieldWeight + minTier;
  }

  static List<_FzfToken> _tokenize(String query) {
    final parts = query.trim().split(RegExp(r'\s+'));
    final tokens = <_FzfToken>[];
    for (final raw in parts) {
      if (raw.isEmpty) continue;
      var s = raw;
      var negated = false;
      if (s.startsWith('!')) {
        negated = true;
        s = s.substring(1);
      }
      var exact = false;
      if (s.startsWith("'")) {
        exact = true;
        s = s.substring(1);
      }
      var prefix = false;
      if (!exact && s.startsWith('^')) {
        prefix = true;
        s = s.substring(1);
      }
      var suffix = false;
      if (!exact && s.endsWith(r'$') && s.length > 1) {
        suffix = true;
        s = s.substring(0, s.length - 1);
      }
      if (s.isEmpty) continue;
      tokens.add(_FzfToken(
        term: s.toLowerCase(),
        negated: negated,
        exact: exact,
        prefix: prefix,
        suffix: suffix,
      ));
    }
    return tokens;
  }

  static int? _matchPositive(_FzfToken token, String target) {
    final term = token.term;
    if (term.isEmpty) return 4;

    if (token.prefix && token.suffix) {
      return target == term ? 4 : null;
    }
    if (token.prefix) {
      if (target == term) return 4;
      return target.startsWith(term) ? 3 : null;
    }
    if (token.suffix) {
      if (target == term) return 4;
      return target.endsWith(term) ? 2 : null;
    }
    if (token.exact) {
      if (target == term) return 4;
      if (target.startsWith(term)) return 3;
      return target.contains(term) ? 2 : null;
    }

    if (target == term) return 4;
    if (target.startsWith(term)) return 3;
    if (target.contains(term)) return 2;
    if (_isSubsequence(term, target)) return 1;
    return null;
  }

  static bool _isSubsequence(String needle, String haystack) {
    var ni = 0;
    for (var hi = 0; hi < haystack.length && ni < needle.length; hi++) {
      if (haystack.codeUnitAt(hi) == needle.codeUnitAt(ni)) {
        ni++;
      }
    }
    return ni == needle.length;
  }
}

class _FzfToken {
  const _FzfToken({
    required this.term,
    required this.negated,
    required this.exact,
    required this.prefix,
    required this.suffix,
  });

  final String term;
  final bool negated;
  final bool exact;
  final bool prefix;
  final bool suffix;
}
