import 'package:flutter/foundation.dart';
import '../core/currency.dart';
import 'bill.dart';
import 'bill_payment.dart';
import 'order_line.dart';
import 'order_node.dart';

@immutable
class ComputedNode {
  const ComputedNode({
    required this.node,
    required this.depth,
    required this.nodePath,
    required this.lines,
    required this.children,
    required this.ownLineCount,
    required this.subtreeLineCount,
    required this.ownSubtotalMinor,
    required this.subtreeSubtotalMinor,
    required this.hasUnsentChanges,
  });

  final OrderNode node;
  final int depth;
  final String nodePath;
  final List<OrderLine> lines;
  final List<ComputedNode> children;
  final int ownLineCount;
  final int subtreeLineCount;
  final int ownSubtotalMinor;
  final int subtreeSubtotalMinor;
  final bool hasUnsentChanges;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is ComputedNode &&
          node == other.node &&
          depth == other.depth &&
          nodePath == other.nodePath &&
          listEquals(lines, other.lines) &&
          listEquals(children, other.children) &&
          ownLineCount == other.ownLineCount &&
          subtreeLineCount == other.subtreeLineCount &&
          ownSubtotalMinor == other.ownSubtotalMinor &&
          subtreeSubtotalMinor == other.subtreeSubtotalMinor &&
          hasUnsentChanges == other.hasUnsentChanges;

  @override
  int get hashCode => Object.hash(
        node,
        depth,
        nodePath,
        Object.hashAll(lines),
        Object.hashAll(children),
        ownLineCount,
        subtreeLineCount,
        ownSubtotalMinor,
        subtreeSubtotalMinor,
        hasUnsentChanges,
      );
}

@immutable
class BillDetail {
  const BillDetail({
    required this.bill,
    required this.rootNode,
    required this.nodesById,
    required this.flatNodes,
    required this.flatLines,
    required this.payments,
    required this.paidSoFarMinor,
    required this.totalItemCount,
    required this.hasUnsentChanges,
  });

  final Bill bill;
  final ComputedNode rootNode;
  final Map<int, ComputedNode> nodesById;
  final List<ComputedNode> flatNodes;
  final List<OrderLine> flatLines;
  final List<BillPayment> payments;
  final int paidSoFarMinor;
  final int totalItemCount;
  final bool hasUnsentChanges;

  bool get isSingleNode => flatNodes.length <= 1;
  int get remainingMinor => bill.totalMinor - paidSoFarMinor;
  bool get needsPaymentReconfirm =>
      bill.isReopened &&
      (bill.status != BillStatus.paid || paidSoFarMinor != bill.totalMinor);

  String paymentBadgeText(String currencySymbol) {
    if (needsPaymentReconfirm) {
      final delta = remainingMinor;
      if (delta == 0) return 'Payment needs re-confirm';
      final sign = delta > 0 ? '+' : '';
      return 'Payment needs re-confirm ($sign${CurrencyFormatter.format(delta, currencySymbol)})';
    }
    if (bill.status == BillStatus.paid) {
      if (payments.isEmpty) return 'Paid';
      if (payments.length == 1) return payments.first.method.label;
      return payments.map((p) => p.method.label).toSet().join(' + ');
    }
    if (paidSoFarMinor > 0) {
      return 'Part ${CurrencyFormatter.format(paidSoFarMinor, currencySymbol)}';
    }
    return 'Unpaid';
  }

  /// Builds the entire node tree and recursive subtotals in memory from flat lists.
  static BillDetail build({
    required Bill bill,
    required List<OrderNode> nodes,
    required List<OrderLine> lines,
    required List<BillPayment> payments,
  }) {
    final childrenByParent = <int?, List<OrderNode>>{};
    for (final n in nodes) {
      childrenByParent.putIfAbsent(n.parentNodeId, () => []).add(n);
    }
    for (final list in childrenByParent.values) {
      list.sort((a, b) {
        final s = a.sortOrder.compareTo(b.sortOrder);
        return s != 0 ? s : a.id.compareTo(b.id);
      });
    }

    final linesByNode = <int, List<OrderLine>>{};
    for (final l in lines) {
      linesByNode.putIfAbsent(l.nodeId, () => []).add(l);
    }

    final billPreviouslySent =
        bill.status == BillStatus.sent ||
        bill.status == BillStatus.paid ||
        nodes.any((n) => n.sentAt != null);

    final nodesById = <int, ComputedNode>{};
    final flatNodes = <ComputedNode>[];

    ComputedNode buildSubtree(OrderNode node, int depth, String parentPath) {
      final path = parentPath.isEmpty ? node.label : '$parentPath > ${node.label}';
      final nodeLines = List<OrderLine>.unmodifiable(linesByNode[node.id] ?? []);
      var ownSub = 0;
      for (final l in nodeLines) {
        ownSub += l.lineTotalMinor;
      }

      final rawChildren = childrenByParent[node.id] ?? const [];
      final builtChildren = <ComputedNode>[];
      var childrenSub = 0;
      var childrenLineCount = 0;

      for (final child in rawChildren) {
        final built = buildSubtree(child, depth + 1, path);
        builtChildren.add(built);
        childrenSub += built.subtreeSubtotalMinor;
        childrenLineCount += built.subtreeLineCount;
      }

      final computed = ComputedNode(
        node: node,
        depth: depth,
        nodePath: path,
        lines: nodeLines,
        children: List<ComputedNode>.unmodifiable(builtChildren),
        ownLineCount: nodeLines.length,
        subtreeLineCount: nodeLines.length + childrenLineCount,
        ownSubtotalMinor: ownSub,
        subtreeSubtotalMinor: ownSub + childrenSub,
        hasUnsentChanges:
            node.hasUnsentChanges(billPreviouslySent: billPreviouslySent),
      );
      nodesById[node.id] = computed;
      return computed;
    }

    final roots = childrenByParent[null] ?? const [];
    final rootOrderNode = roots.isNotEmpty
        ? roots.first
        : OrderNode(
            id: -1,
            billId: bill.id,
            parentNodeId: null,
            label: 'Order',
            sortOrder: 0,
            createdAt: bill.createdAt,
            updatedAt: bill.updatedAt,
            sentAt: null,
          );

    final root = buildSubtree(rootOrderNode, 1, '');

    void collectPreOrder(ComputedNode current) {
      flatNodes.add(current);
      for (final c in current.children) {
        collectPreOrder(c);
      }
    }

    collectPreOrder(root);

    var paidMinor = 0;
    for (final p in payments) {
      paidMinor += p.amountMinor;
    }

    final anyUnsent = flatNodes.any((n) => n.hasUnsentChanges);

    return BillDetail(
      bill: bill,
      rootNode: root,
      nodesById: Map.unmodifiable(nodesById),
      flatNodes: List.unmodifiable(flatNodes),
      flatLines: List.unmodifiable(lines),
      payments: List.unmodifiable(payments),
      paidSoFarMinor: paidMinor,
      totalItemCount: lines.length,
      hasUnsentChanges: anyUnsent,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is BillDetail &&
          bill == other.bill &&
          rootNode == other.rootNode &&
          listEquals(payments, other.payments) &&
          paidSoFarMinor == other.paidSoFarMinor &&
          totalItemCount == other.totalItemCount &&
          hasUnsentChanges == other.hasUnsentChanges;

  @override
  int get hashCode => Object.hash(
        bill,
        rootNode,
        Object.hashAll(payments),
        paidSoFarMinor,
        totalItemCount,
        hasUnsentChanges,
      );
}
