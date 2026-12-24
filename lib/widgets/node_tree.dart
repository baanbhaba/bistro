import 'package:flutter/material.dart';
import '../core/currency.dart';
import '../core/theme.dart';
import '../models/bill_tree.dart';
import '../models/order_line.dart';

class NodeTreeView extends StatelessWidget {
  const NodeTreeView({
    super.key,
    required this.detail,
    required this.currencySymbol,
    required this.selectedNodeId,
    required this.collapsedNodeIds,
    required this.onSelectNode,
    required this.onToggleCollapse,
    required this.onTapLine,
    required this.onLongPressLine,
    required this.onLongPressNode,
  });

  final BillDetail detail;
  final String currencySymbol;
  final int selectedNodeId;
  final Set<int> collapsedNodeIds;
  final ValueChanged<int> onSelectNode;
  final ValueChanged<int> onToggleCollapse;
  final ValueChanged<OrderLine> onTapLine;
  final ValueChanged<OrderLine> onLongPressLine;
  final ValueChanged<ComputedNode> onLongPressNode;

  @override
  Widget build(BuildContext context) {
    if (detail.totalItemCount == 0 && detail.isSingleNode) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(16),
          child: Text(
            'No items yet. Tap the menu to add.',
            style: TextStyle(color: BistroTheme.inkMuted, fontSize: 13),
          ),
        ),
      );
    }

    // Single-node bills render as flat line list with zero tree chrome.
    if (detail.isSingleNode) {
      final lines = detail.rootNode.lines;
      return ListView.separated(
        padding: const EdgeInsets.symmetric(vertical: 4),
        itemCount: lines.length,
        separatorBuilder: (_, __) =>
            const Divider(height: 1, color: BistroTheme.divider),
        itemBuilder: (context, index) => _LineRow(
          line: lines[index],
          indent: 0,
          currencySymbol: currencySymbol,
          onTap: () => onTapLine(lines[index]),
          onLongPress: () => onLongPressLine(lines[index]),
        ),
      );
    }

    final rows = <Widget>[];
    void buildRecursive(ComputedNode node) {
      final isSelected = node.node.id == selectedNodeId;
      final isCollapsed = collapsedNodeIds.contains(node.node.id);
      final indent = (node.depth - 1) * 14.0;

      rows.add(
        InkWell(
          onTap: () => onSelectNode(node.node.id),
          onLongPress: () => onLongPressNode(node),
          child: Container(
            color: isSelected ? BistroTheme.surfaceSelected : BistroTheme.bg,
            padding: EdgeInsets.only(
              left: 8 + indent,
              right: 10,
              top: 6,
              bottom: 6,
            ),
            child: Row(
              children: [
                InkWell(
                  onTap: () => onToggleCollapse(node.node.id),
                  child: Icon(
                    isCollapsed ? Icons.chevron_right : Icons.expand_more,
                    size: 18,
                    color: BistroTheme.inkMuted,
                  ),
                ),
                const SizedBox(width: 4),
                Expanded(
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          node.node.label,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight:
                                isSelected ? FontWeight.w700 : FontWeight.w600,
                            color: BistroTheme.ink,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        '(${node.subtreeLineCount})',
                        style: BistroTheme.tabular.copyWith(
                          fontSize: 11,
                          color: BistroTheme.inkMuted,
                        ),
                      ),
                      if (node.hasUnsentChanges) ...[
                        const SizedBox(width: 6),
                        Container(
                          width: 6,
                          height: 6,
                          decoration: const BoxDecoration(
                            color: BistroTheme.warningAmber,
                            shape: BoxShape.circle,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                Text(
                  CurrencyFormatter.format(
                    node.subtreeSubtotalMinor,
                    currencySymbol,
                  ),
                  style: BistroTheme.tabular.copyWith(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: BistroTheme.ink,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
      rows.add(const Divider(height: 1, color: BistroTheme.divider));

      if (!isCollapsed) {
        for (final line in node.lines) {
          rows.add(
            _LineRow(
              line: line,
              indent: indent + 18,
              currencySymbol: currencySymbol,
              onTap: () => onTapLine(line),
              onLongPress: () => onLongPressLine(line),
            ),
          );
          rows.add(const Divider(height: 1, color: BistroTheme.divider));
        }
        for (final child in node.children) {
          buildRecursive(child);
        }
      }
    }

    buildRecursive(detail.rootNode);

    return ListView(
      padding: const EdgeInsets.only(bottom: 8),
      children: rows,
    );
  }
}

class _LineRow extends StatelessWidget {
  const _LineRow({
    required this.line,
    required this.indent,
    required this.currencySymbol,
    required this.onTap,
    required this.onLongPress,
  });

  final OrderLine line;
  final double indent;
  final String currencySymbol;
  final VoidCallback onTap;
  final VoidCallback onLongPress;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      onLongPress: onLongPress,
      child: Container(
        color: BistroTheme.surface,
        padding: EdgeInsets.only(
          left: 10 + indent,
          right: 10,
          top: 7,
          bottom: 7,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    '${line.qty} x ${line.itemName} — ${CurrencyFormatter.format(line.unitPriceMinor, currencySymbol)}',
                    style: BistroTheme.tabular.copyWith(
                      fontSize: 13,
                      color: BistroTheme.ink,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Text(
                  CurrencyFormatter.format(line.lineTotalMinor, currencySymbol),
                  style: BistroTheme.tabular.copyWith(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: BistroTheme.ink,
                  ),
                ),
              ],
            ),
            for (final ex in line.extras)
              Padding(
                padding: const EdgeInsets.only(left: 12, top: 2),
                child: Text(
                  '+ ${ex.extraName}${ex.qty > 1 ? ' x${ex.qty}' : ''} (${CurrencyFormatter.format(ex.priceMinor, currencySymbol)})',
                  style: BistroTheme.tabular.copyWith(
                    fontSize: 11,
                    color: BistroTheme.inkMuted,
                  ),
                ),
              ),
            if (line.notes != null && line.notes!.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(left: 12, top: 2),
                child: Text(
                  line.notes!,
                  style: const TextStyle(
                    fontSize: 11,
                    fontStyle: FontStyle.italic,
                    color: BistroTheme.inkMuted,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
