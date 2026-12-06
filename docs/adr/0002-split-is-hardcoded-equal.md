# 0002 - Split is hardcoded to equal; no splitRule field on the List

Equal Split is the only rule: total Payments are divided across current Members in integer cents. Owed is each Member's assigned share minus their contributions; leftover cents are assigned in stable Member order, Owner first.

A departed Member's Payments remain in the total, but only remaining Members receive shares. A lone Member sees the total and no Owed figure.

A `splitRule` field could only hold one value, so the List does not have one. Add a migration if another rule is ever introduced.
