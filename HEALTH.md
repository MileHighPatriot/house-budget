# Financial Health

Baseline on the development branch passed 624 tests, typecheck, build and the README scrub command. The primary balance drives forecast and safe spending. Imported matches supply actual payments. Settings sync as one household record under existing membership policies. No production changes or live access tests.

## Using Home → Financial Health

Apply 0011_health.sql in a test environment before enabling remote writes. Both nullable columns inherit household RLS. Health settings, business notes and weeks travel together under existing settings conflict handling. Concurrent offline edits can require reconciliation. A week starts Sunday in Denver and captures the first visit only. Missing weeks stay empty. Subscription payments use recorded paid or partial amounts for bills due this month. Monthly net uses monthSummary. Deferred and overdue totals can overlap.

Expected uses the existing daily forecast. Conservative adjusts estimated checks, tips, estimated installments and daily spending. Stress shifts future unlanded pay by calendar days and posts one expense on the later of today or the balance date. Low subtracts same-day deposits from closing cash to test withdrawal order. Recovery can occur at close that same day. Safe spending remains the existing closing-balance calculation, with an additional figure subtracting inside savings. Other views retain their original behavior.

Assign each rent component once. Use a single rent bill with plan parts or separate Flex bills, never both. Only separately billed fees get the Fee role. Coverage checks planned payment dates against the floor before deposits. The rent gap compares next month's assigned obligations with saved rent goals. Outside savings never reduce cash. Windfalls show horizon closing cash plus receipt less new allocations only. Use Quick add for missing actual income and refresh the bank balance. Scenarios are temporary.

Twice-monthly rules supersede the original cadence from the effective date. Configure on Health for ordinary streams. Original cadence fields remain for history. Days clamp to month end, early deposit offset precedes business-day adjustment. Review manual records and separate streams for duplicates. Business net equals gross less expenses and tax reserves. Transfers are positive transaction references counted once, never added to the balance. Replace a projection manually when confirming.

Generate a static synthetic preview with HEALTH_PREVIEW=1 npm test -- tests/health.test.ts and open /tmp/health-preview.html.
