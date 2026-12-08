importScripts("../lib/xlsx.full.min.js");

const readOptions = {
  type: "array",
  dense: true,
  cellFormula: false,
  cellHTML: false,
  cellStyles: false,
  cellNF: false,
  cellDates: false,
  bookVBA: false,
};

self.onmessage = event => {
  try {
    const workbook = XLSX.read(event.data, readOptions);
    if (!workbook.SheetNames.length) throw new Error("Excel file contains no sheets");
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
    self.postMessage({ rows });
  } catch (error) {
    self.postMessage({ error: error.message || "Could not read the Excel file" });
  }
};
