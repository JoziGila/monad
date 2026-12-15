# Workbooks that people trust

Part of [[office]]. Change this page when a workbook teaches you something.

- Inputs, calculation and output live apart: an Inputs sheet (every assumption, with its source
  and date in the next column), the model sheets, and a Summary that a person reads first.
- Formulas, never pasted results: a reader must be able to click any figure and follow it back to
  an input. One formula per column, filled down; no hard-coded number inside a formula.
- Units in every header ("Patients (k)", "Price (USD/yr)"), one unit per column, years across.
- Number formats on every figure: thousands separators, sensible decimals, percentages as %.
- Name the cells that matter (names read better than C17 in a formula).
- Checks on the Summary: totals that must agree, shares that must sum to 100%, shown as a row
  that reads OK or names what broke. `office check` must come back clean.
- Freeze the header row and the label column; widths fit their content; no merged cells in data.
- Before ready: render the Summary, read it as they would, and run the checks.
