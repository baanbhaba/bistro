/// Typed domain exceptions with terse one-line user messages.
class BistroException implements Exception {
  const BistroException(this.message);

  final String message;

  @override
  String toString() => message;
}

class TreeDepthException extends BistroException {
  const TreeDepthException() : super('Maximum node depth of 5 reached.');
}

class CycleMoveException extends BistroException {
  const CycleMoveException()
      : super('Cannot move node into itself or its descendant.');
}

class RootImmutableException extends BistroException {
  const RootImmutableException() : super('Root node cannot be modified.');
}

class PaymentValidationException extends BistroException {
  const PaymentValidationException(super.message);
}

class EmptyBillPaymentException extends BistroException {
  const EmptyBillPaymentException() : super('No items.');
}

class InvalidDateRangeException extends BistroException {
  const InvalidDateRangeException() : super('From must be before To.');
}

class IntegrityFailureException extends BistroException {
  const IntegrityFailureException(super.message);
}

class WhitelistException extends BistroException {
  const WhitelistException()
      : super('Selected extra is not allowed for this item.');
}

class ReferenceConstraintException extends BistroException {
  const ReferenceConstraintException(super.message);
}
