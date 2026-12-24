import 'package:bistro/core/search.dart';
import 'package:flutter_test/flutter_test.dart';

class _SearchItem {
  const _SearchItem(this.name, this.freq);
  final String name;
  final int freq;
}

void main() {
  group('FzfSearch operators and ranking', () {
    test('supports subsequence, AND, !exclusion, ^prefix, suffix\$, and \'exact', () {
      expect(FzfSearch.matchScore('pnt', 'Paneer Tikka'), 1);
      expect(FzfSearch.matchScore('paneer tikka', 'Paneer Tikka Masala'), isNotNull);
      expect(FzfSearch.matchScore('paneer !tikka', 'Paneer Tikka'), isNull);
      expect(FzfSearch.matchScore('paneer !tikka', 'Paneer Butter Masala'), isNotNull);
      expect(FzfSearch.matchScore('^paneer', 'Paneer Tikka'), 3);
      expect(FzfSearch.matchScore('^tikka', 'Paneer Tikka'), isNull);
      expect(FzfSearch.matchScore('tikka\$', 'Paneer Tikka'), 2);
      expect(FzfSearch.matchScore("'butter mas", 'Paneer Butter Masala'), 2);
      expect(FzfSearch.matchScore("'pbm", 'Paneer Butter Masala'), isNull);
    });

    test('ranks exact > prefix > substring > subsequence, then 7d freq, then alpha', () {
      const items = [
        _SearchItem('Super Tea House', 100), // substring
        _SearchItem('T E A', 200), // subsequence
        _SearchItem('Tea Latte', 5), // prefix
        _SearchItem('Tea', 1), // exact
        _SearchItem('Tea Masala', 10), // prefix higher freq
      ];

      final ranked = FzfSearch.filterAndRank<_SearchItem>(
        query: 'tea',
        items: items,
        labelOf: (i) => i.name,
        frequencyOf: (i) => i.freq,
      );

      expect(
        ranked.map((e) => e.name).toList(),
        ['Tea', 'Tea Masala', 'Tea Latte', 'Super Tea House', 'T E A'],
      );
    });

    test('home search boosts table-number match above item-name match for numeric input', () {
      final tableMatchScore = FzfSearch.scoreHomeOrder(
        query: '5',
        orderNumber: '12',
        tableNumber: '5',
        itemNames: ['Paneer Tikka'],
        notes: null,
      );
      final itemMatchScore = FzfSearch.scoreHomeOrder(
        query: '5',
        orderNumber: '12',
        tableNumber: '1',
        itemNames: ['Combo 5'],
        notes: null,
      );
      expect(tableMatchScore, isNotNull);
      expect(itemMatchScore, isNotNull);
      expect(tableMatchScore!, greaterThan(itemMatchScore!));
    });
  });
}
