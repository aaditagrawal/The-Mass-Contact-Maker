document.addEventListener("DOMContentLoaded", () => {
  const dropZone = document.getElementById("drop-zone");
  const fileInput = document.getElementById("file-input");
  const fileName = document.getElementById("file-name");
  const form = document.getElementById("contact-form");
  const groupNameInput = document.getElementById("group-name");
  const submitBtn = document.getElementById("submit-btn");
  const statusAlert = document.getElementById("status-alert");
  const phoneColumnSelector = document.getElementById("phone-column-selector");
  const firstNameColumnSelector = document.getElementById("first-name-column-selector");
  const lastNameColumnSelector = document.getElementById("last-name-column-selector");
  const emailColumnSelector = document.getElementById("email-column-selector");
  const countryCodeSelector = document.getElementById("country-code");
  const advancedToggle = document.getElementById("advanced-toggle");
  const advancedOptions = document.getElementById("advanced-options");
  const rangeOptions = document.getElementById("range-options");
  const batchOptions = document.getElementById("batch-options");
  const batchTypeRadios = document.getElementsByName("batch-type");
  const namingStrategyRadios = document.getElementsByName("naming-strategy");
  const rangeStart = document.getElementById("range-start");
  const rangeEnd = document.getElementById("range-end");
  const batchSize = document.getElementById("batch-size");
  const dataPreview = document.getElementById("data-preview");
  const totalRowsSpan = document.getElementById("total-rows");
  const validPhonesSpan = document.getElementById("valid-phones");
  const previewList = document.getElementById("preview-list");

  const excelOptions = {
    type: "array",
    dense: true,
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    cellNF: false,
    cellDates: false,
    bookVBA: false,
  };
  const emptyRow = [];
  let currentData = null;
  let previewCache = null;
  let importGeneration = 0;
  let excelWorker = null;
  let excelChain = Promise.resolve();

  function columnLabel(index) {
    let label = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
    }
    return label;
  }

  function escapeVcard(value) {
    const text = String(value);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 92 || code === 59 || code === 44 || code === 10 || code === 13) {
        let out = text.slice(0, i);
        for (; i < text.length; i++) {
          const char = text[i];
          if (char === "\\") out += "\\\\";
          else if (char === "\n") out += "\\n";
          else if (char === "\r") {
            if (text[i + 1] === "\n") i++;
            out += "\\n";
          } else if (char === ";") out += "\\;";
          else if (char === ",") out += "\\,";
          else out += char;
        }
        return out;
      }
    }
    return text;
  }

  function formatPhone(value, countryCode) {
    const raw = String(value).trim();
    if (raw.startsWith("+")) return "+" + raw.replace(/\D/g, "");
    if (raw.startsWith("00")) return "+" + raw.slice(2).replace(/\D/g, "");
    const national = raw.replace(/\D/g, "");
    return countryCode ? countryCode + national.replace(/^0+/, "") : national;
  }

  function validatePhoneNumber(number) {
    if (!number) return false;
    const text = String(number);
    let digits = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 48 && code <= 57 && ++digits >= 10) return true;
    }
    return false;
  }

  function sanitizeGroup(name) {
    return name.replace(/[<>:"/\\|?*]/g, "_");
  }

  function checkedValue(radios, fallback) {
    for (let i = 0; i < radios.length; i++) {
      if (radios[i].checked) return radios[i].value;
    }
    return fallback;
  }

  function optionalColumn(selector) {
    return selector && selector.value !== "" ? parseInt(selector.value, 10) : null;
  }

  function fieldText(row, index) {
    if (index == null) return "";
    const value = row[index];
    return value ? String(value).trim() : "";
  }

  function contactNames(position, strategy, group, firstName, lastName) {
    const sequential = `${group}_${String(position).padStart(3, "0")}`;
    if (strategy === "sequential") return { firstName: sequential, lastName: "", displayName: sequential };
    if (strategy === "mixed") {
      return {
        firstName: sequential,
        lastName,
        displayName: lastName ? `${sequential} ${lastName}` : sequential,
      };
    }
    if (firstName || lastName) {
      return { firstName, lastName, displayName: `${firstName} ${lastName}`.trim() };
    }
    return { firstName: sequential, lastName: "", displayName: sequential };
  }

  function successMessage(valid, total, strategy) {
    const strategyText = strategy === "sequential"
      ? "with sequential numbering"
      : strategy === "mixed"
        ? "with mixed naming (group + sequential first names, column last names)"
        : "using column data";
    return `Successfully created VCF with ${valid} contacts ${strategyText} out of ${total} total records.`;
  }

  function renderCard(names, phone, naming, email) {
    let card = `BEGIN:VCARD\nVERSION:3.0\nN:${escapeVcard(names.lastName)};${escapeVcard(names.firstName)};;;\nFN:${escapeVcard(names.displayName)}\nTEL;TYPE=CELL:${formatPhone(phone, naming.country)}\n`;
    if (email) card += `EMAIL:${escapeVcard(email)}\n`;
    card += `X-WhatsApp-Group:${naming.escapedGroup}\nEND:VCARD\n\n`;
    return card;
  }

  function makeNaming(groupName) {
    const group = sanitizeGroup(groupName);
    return {
      strategy: checkedValue(namingStrategyRadios, "use-columns"),
      country: countryCodeSelector.value,
      group,
      escapedGroup: escapeVcard(group),
    };
  }

  function writeRows(rows, start, end, cols, naming) {
    const parts = [];
    let valid = 0;
    for (let index = start; index < end; index++) {
      const row = rows[index];
      const list = Array.isArray(row) ? row : emptyRow;
      const phone = list[cols.phone];
      if (!validatePhoneNumber(phone)) continue;
      const names = contactNames(
        index + 1,
        naming.strategy,
        naming.group,
        fieldText(list, cols.first),
        fieldText(list, cols.last),
      );
      parts.push(renderCard(names, phone, naming, fieldText(list, cols.email)));
      valid++;
    }
    return { text: parts.join(""), valid };
  }

  function declaredDelimiter(text, start) {
    if (text.slice(start, start + 4) !== "sep=" || start + 4 >= text.length) return null;
    const delimiter = text.charCodeAt(start + 4);
    const after = start + 5;
    const code = text.charCodeAt(after);
    if (after < text.length && code !== 10 && code !== 13) return null;
    let next = after;
    if (code === 13) next++;
    if (text.charCodeAt(next) === 10) next++;
    return { delimiter, next };
  }

  function guessDelimiter(text) {
    const counts = [0, 0, 0, 0];
    const codes = [44, 9, 59, 124];
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 34) {
        if (quoted && text.charCodeAt(i + 1) === 34) {
          i++;
          continue;
        }
        quoted = !quoted;
        continue;
      }
      if (quoted) continue;
      if (code === 44) counts[0]++;
      else if (code === 9) counts[1]++;
      else if (code === 59) counts[2]++;
      else if (code === 124) counts[3]++;
    }
    let best = 0;
    for (let i = 1; i < counts.length; i++) {
      if (counts[i] > counts[best]) best = i;
    }
    return codes[best];
  }

  function parseCsv(text) {
    const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    const declared = declaredDelimiter(text, bom);
    const delimiter = declared ? declared.delimiter : guessDelimiter(text);
    const rows = [];
    let row = [];
    let i = declared ? declared.next : 0;
    const n = text.length;
    const finishRow = () => {
      rows.push(row);
      row = [];
    };
    while (i < n) {
      if (text.charCodeAt(i) === 34) {
        i++;
        const parts = [];
        let start = i;
        while (i < n) {
          if (text.charCodeAt(i) === 34) {
            parts.push(text.slice(start, i));
            if (text.charCodeAt(i + 1) === 34) {
              parts.push('"');
              i += 2;
              start = i;
              continue;
            }
            i++;
            break;
          }
          i++;
        }
        row.push(parts.length === 1 ? parts[0] : parts.join(""));
      } else {
        const start = i;
        let code = text.charCodeAt(i);
        while (i < n && code !== delimiter && code !== 10 && code !== 13) code = text.charCodeAt(++i);
        row.push(text.slice(start, i));
      }
      const code = text.charCodeAt(i);
      if (code === delimiter) {
        i++;
        continue;
      }
      if (code === 13) {
        i++;
        if (text.charCodeAt(i) === 10) i++;
        finishRow();
        continue;
      }
      if (code === 10) {
        i++;
        finishRow();
        continue;
      }
      if (i >= n) {
        finishRow();
        break;
      }
      const start = i;
      let extra = code;
      while (i < n && extra !== delimiter && extra !== 10 && extra !== 13) extra = text.charCodeAt(++i);
      row[row.length - 1] += text.slice(start, i);
    }
    if (row.length) rows.push(row);
    let width = 0;
    let ragged = false;
    for (let r = 0; r < rows.length; r++) {
      const length = rows[r].length;
      if (length > width) {
        if (width) ragged = true;
        width = length;
      } else if (length < width) ragged = true;
    }
    if (ragged) {
      for (let r = 0; r < rows.length; r++) {
        const current = rows[r];
        while (current.length < width) current.push("");
      }
    }
    return rows;
  }

  function nativeWorker() {
    return typeof Worker === "function" && String(Worker).includes("[native code]");
  }

  function loadXlsx() {
    if (typeof XLSX !== "undefined") return Promise.resolve();
    if (!loadXlsx.promise) {
      loadXlsx.promise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = new URL("lib/xlsx.full.min.js", document.baseURI).href;
        script.onload = () => {
          if (typeof XLSX === "undefined") reject(new Error("Excel parser failed to start"));
          else resolve();
        };
        script.onerror = () => reject(new Error("Could not load the Excel parser"));
        document.head.appendChild(script);
      });
    }
    return loadXlsx.promise;
  }

  function rowsFromExcelLocal(data) {
    const workbook = XLSX.read(data, excelOptions);
    if (!workbook.SheetNames.length) throw new Error("Excel file contains no sheets");
    return XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
  }

  function readExcelOnWorker(data) {
    const run = () => new Promise((resolve, reject) => {
      const worker = excelWorker || (excelWorker = new Worker(new URL("scripts/xlsx-worker.js", document.baseURI)));
      const cleanup = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
      };
      const onMessage = event => {
        cleanup();
        if (event.data && event.data.error) reject(new Error(event.data.error));
        else resolve(event.data.rows);
      };
      const onError = () => {
        cleanup();
        excelWorker = null;
        worker.terminate();
        reject(new Error("Could not read the Excel file"));
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage(data);
    });
    const job = excelChain.then(run, run);
    excelChain = job.then(() => {}, () => {});
    return job;
  }

  async function rowsFromExcel(data) {
    if (nativeWorker()) {
      try {
        return await readExcelOnWorker(data);
      } catch (error) {
        if (error.message !== "Could not read the Excel file") throw error;
        await loadXlsx();
      }
    } else if (typeof XLSX === "undefined") {
      await loadXlsx();
    }
    return rowsFromExcelLocal(data);
  }

  if (
    !dropZone ||
    !fileInput ||
    !fileName ||
    !form ||
    !groupNameInput ||
    !submitBtn ||
    !statusAlert ||
    !phoneColumnSelector ||
    !advancedToggle ||
    !advancedOptions ||
    !rangeOptions ||
    !batchOptions ||
    !rangeStart ||
    !rangeEnd ||
    !batchSize
  ) {
    console.error("Required DOM elements not found");
    return;
  }

  function populateColumnSelector(headers) {
    try {
      if (!Array.isArray(headers)) throw new Error("Invalid headers format");
      const selectors = [phoneColumnSelector, firstNameColumnSelector, lastNameColumnSelector, emailColumnSelector];
      const placeholders = [
        "Select Phone Number Column",
        "Select First Name Column (Optional)",
        "Select Last Name Column (Optional)",
        "Select Email Column (Optional)",
      ];
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < headers.length; i++) {
        const option = document.createElement("option");
        option.value = String(i);
        const header = headers[i] ? ` (${headers[i]})` : "";
        option.textContent = `Column ${columnLabel(i)}${header}`;
        fragment.appendChild(option);
      }
      for (let selectorIndex = 0; selectorIndex < selectors.length; selectorIndex++) {
        const selector = selectors[selectorIndex];
        if (!selector) continue;
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = placeholders[selectorIndex];
        selector.replaceChildren(placeholder, fragment.cloneNode(true));
      }
    } catch (error) {
      console.error("Error populating column selector:", error);
      showStatus("error", `Error setting up column selection options: ${error.message}`);
    }
  }

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add("active");
  });

  dropZone.addEventListener("dragleave", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove("active");
  });

  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove("active");
    handleFile(e.dataTransfer.files[0]);
  });

  dropZone.addEventListener("click", () => {
    fileInput.click();
  });

  fileInput.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) handleFile(file);
  });

  advancedToggle.addEventListener("click", () => {
    advancedOptions.classList.toggle("hidden");
  });

  batchTypeRadios.forEach((radio) => {
    radio.addEventListener("change", (e) => {
      try {
        rangeOptions.classList.add("hidden");
        batchOptions.classList.add("hidden");
        if (e.target.value === "range") rangeOptions.classList.remove("hidden");
        else if (e.target.value === "batch") batchOptions.classList.remove("hidden");
      } catch (error) {
        console.error("Error handling batch type change:", error);
      }
    });
  });

  async function handleFile(file) {
    let generation = 0;
    try {
      if (!file) {
        showStatus("error", "No file selected.");
        return;
      }
      const lowerName = file.name.toLowerCase();
      if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".xls") && !lowerName.endsWith(".csv")) {
        showStatus("error", "Please select a valid Excel or CSV file.");
        return;
      }
      generation = ++importGeneration;
      fileName.textContent = `Selected file: ${file.name}`;

      let allRows;
      if (lowerName.endsWith(".csv")) {
        const text = await file.text();
        if (generation !== importGeneration) return;
        if (!text.trim()) throw new Error("File is empty");
        allRows = parseCsv(text);
      } else {
        allRows = await rowsFromExcel(await file.arrayBuffer());
        if (generation !== importGeneration) return;
      }
      const headers = allRows[0] || [];
      if (headers.length === 0) throw new Error("No headers found in file");
      if (generation !== importGeneration) return;

      currentData = allRows.slice(1);
      previewCache = null;
      populateColumnSelector(headers);
      updateDataPreview();
    } catch (error) {
      if (!generation || generation !== importGeneration) return;
      currentData = null;
      previewCache = null;
      dataPreview.classList.add("hidden");
      console.error("File processing error:", error);
      showStatus("error", `Error reading file: ${error.message || "Unknown error occurred"}`);
    }
  }

  [phoneColumnSelector, firstNameColumnSelector, lastNameColumnSelector, emailColumnSelector].forEach(selector => {
    selector?.addEventListener("change", updateDataPreview);
  });
  namingStrategyRadios.forEach(radio => radio.addEventListener("change", updateDataPreview));
  groupNameInput.addEventListener("input", updateDataPreview);

  function previewModel() {
    const phoneColumn = phoneColumnSelector.value;
    if (!phoneColumn) return null;
    if (previewCache && previewCache.phoneColumn === phoneColumn && previewCache.data === currentData) return previewCache;
    const phoneIndex = parseInt(phoneColumn, 10);
    const samples = [];
    let valid = 0;
    for (let index = 0; index < currentData.length; index++) {
      const row = currentData[index];
      if (!Array.isArray(row) || row.length <= phoneIndex) continue;
      if (!validatePhoneNumber(row[phoneIndex])) continue;
      valid++;
      if (samples.length < 5) samples.push({ row, index });
    }
    previewCache = { phoneColumn, data: currentData, phoneIndex, total: currentData.length, valid, samples, signature: null };
    return previewCache;
  }

  function updateDataPreview() {
    if (!currentData || !dataPreview) return;
    const model = previewModel();
    if (!model) {
      dataPreview.classList.add("hidden");
      return;
    }
    const strategy = checkedValue(namingStrategyRadios, "use-columns");
    const group = sanitizeGroup(groupNameInput.value.trim() || "Contact");
    const firstIndex = optionalColumn(firstNameColumnSelector);
    const lastIndex = optionalColumn(lastNameColumnSelector);
    const emailIndex = optionalColumn(emailColumnSelector);
    const lines = [];
    for (let i = 0; i < model.samples.length; i++) {
      const sample = model.samples[i];
      const names = contactNames(
        sample.index + 1,
        strategy,
        group,
        fieldText(sample.row, firstIndex),
        fieldText(sample.row, lastIndex),
      );
      lines.push(names.displayName, sample.row[model.phoneIndex], emailIndex == null ? "" : (sample.row[emailIndex] || ""));
    }
    const signature = `${model.total}\n${model.valid}\n${lines.join("\n")}`;
    if (model.signature === signature && !dataPreview.classList.contains("hidden")) return;
    model.signature = signature;
    totalRowsSpan.textContent = model.total;
    validPhonesSpan.textContent = model.valid;
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < model.samples.length; i++) {
      const base = i * 3;
      const div = document.createElement("div");
      div.className = "preview-contact";
      const fields = [["contact-name", lines[base]], ["contact-phone", lines[base + 1]], ["contact-email", lines[base + 2]]];
      for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
        const value = fields[fieldIndex][1];
        if (!value) continue;
        const field = document.createElement("div");
        field.className = fields[fieldIndex][0];
        field.textContent = String(value);
        div.appendChild(field);
      }
      fragment.appendChild(div);
    }
    previewList.replaceChildren(fragment);
    dataPreview.classList.remove("hidden");
  }

  function createVcfContacts(contactsData, startIndex = 0) {
    if (!Array.isArray(contactsData) || contactsData.length === 0) {
      throw new Error("No valid contact data provided");
    }
    const groupName = groupNameInput.value.trim();
    if (!groupName) throw new Error("Group name is required");
    const naming = makeNaming(groupName);
    const parts = [];
    let valid = 0;
    for (let index = 0; index < contactsData.length; index++) {
      const contact = contactsData[index] || {};
      if (!validatePhoneNumber(contact.phone)) continue;
      const names = contactNames(
        startIndex + index + 1,
        naming.strategy,
        naming.group,
        contact.firstName || "",
        contact.lastName || "",
      );
      const email = contact.email ? String(contact.email).trim() : "";
      parts.push(renderCard(names, contact.phone, naming, email));
      valid++;
    }
    if (valid === 0) throw new Error("No valid phone numbers found");
    showStatus("success", successMessage(valid, contactsData.length, naming.strategy));
    return parts.join("");
  }

  function showStatus(type, message) {
    try {
      if (!statusAlert) {
        console.error("Status alert element not found");
        return;
      }
      statusAlert.className = `alert ${type}`;
      statusAlert.textContent = message;
      statusAlert.classList.remove("hidden");
    } catch (error) {
      console.error("Error showing status:", error);
    }
  }

  function setTimedLinkColor() {
    try {
      const hour = new Date().getHours();
      const color = hour >= 6 && hour < 18 ? "#FFC799" : "#99FFE4";
      document.documentElement.style.setProperty("--time-based-color", color);
    } catch (error) {
      console.error("Error setting timed link color:", error);
    }
  }

  setTimedLinkColor();
  setInterval(setTimedLinkColor, 60000);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      if (!currentData) {
        showStatus("error", "Please select an Excel or CSV file.");
        return;
      }
      if (!phoneColumnSelector.value) {
        showStatus("error", "Please select the column containing phone numbers.");
        return;
      }
      const trimmedGroup = groupNameInput.value.trim();
      if (!trimmedGroup) {
        showStatus("error", "Please enter a group name.");
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Processing...";

      const rows = currentData;
      if (rows.length === 0) throw new Error("No valid data found in selected columns");
      const cols = {
        phone: parseInt(phoneColumnSelector.value, 10),
        first: optionalColumn(firstNameColumnSelector),
        last: optionalColumn(lastNameColumnSelector),
        email: optionalColumn(emailColumnSelector),
      };
      const naming = makeNaming(trimmedGroup);
      const batchKind = checkedValue(batchTypeRadios, "");
      if (!batchKind) throw new Error("Please select a batch type");
      const downloadName = groupNameInput.value;

      if (batchKind === "single") {
        const written = writeRows(rows, 0, rows.length, cols, naming);
        if (!written.valid) throw new Error("No valid phone numbers found");
        showStatus("success", successMessage(written.valid, rows.length, naming.strategy));
        ContactFiles.downloadBlob(new Blob([written.text], { type: "text/vcard;charset=utf-8" }), `${downloadName}_contacts.vcf`);
      } else if (batchKind === "range") {
        const start = parseInt(rangeStart.value, 10) - 1;
        const end = parseInt(rangeEnd.value, 10);
        if (isNaN(start) || isNaN(end) || start < 0 || end <= start || end > rows.length) {
          throw new Error("Invalid range values");
        }
        const written = writeRows(rows, start, end, cols, naming);
        if (!written.valid) throw new Error("No valid phone numbers found");
        showStatus("success", successMessage(written.valid, end - start, naming.strategy));
        ContactFiles.downloadBlob(
          new Blob([written.text], { type: "text/vcard;charset=utf-8" }),
          `${downloadName}_${start + 1}-${end}_contacts.vcf`,
        );
      } else if (batchKind === "batch") {
        const size = parseInt(batchSize.value, 10);
        if (isNaN(size) || size <= 0 || size > rows.length) throw new Error("Invalid batch size");
        const files = [];
        let valid = 0;
        for (let index = 0; index < rows.length; index += size) {
          const end = Math.min(index + size, rows.length);
          const written = writeRows(rows, index, end, cols, naming);
          if (!written.valid) continue;
          valid += written.valid;
          files.push({
            name: `${downloadName}_batch${Math.floor(index / size) + 1}_contacts.vcf`,
            content: written.text,
          });
        }
        if (!files.length) throw new Error("No valid phone numbers found");
        showStatus("success", successMessage(valid, rows.length, naming.strategy));
        ContactFiles.downloadBlob(await ContactFiles.createZip(files), `${downloadName}_contacts.zip`);
      }
    } catch (error) {
      console.error("Processing error:", error);
      showStatus("error", error.message || "Error processing file. Please check your inputs and try again.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<span class="button-content"><span class="icon">📤</span> Generate VCF</span>';
    }
  });
});
