/* My Stuff Tracker - plain JavaScript, no build step required. */
const {
  Plugin, ItemView, Modal, Setting, PluginSettingTab, Notice, TFile, TFolder,
  AbstractInputSuggest, MarkdownRenderer, normalizePath, setIcon,
} = require("obsidian");

const VIEW_TYPE = "my-stuff-tracker-view";
const CAT_TYPE = "stuff-category";
const ITEM_TYPE = "stuff-item";
const STATUSES = ["Keep", "To confirm", "To decide", "Let go"];
const DEFAULT_SETTINGS = { folder: "", currency: "$" };

/* ---------- helpers ---------- */

function sanitizeName(name) {
  return String(name || "").replace(/[\\/:*?"<>|#^\[\]]/g, "").replace(/\s+/g, " ").trim();
}

function parseLink(v) {
  if (!v) return "";
  const s = String(Array.isArray(v) ? v[0] : v);
  const m = s.match(/\[\[([^\]|#]+)/);
  return (m ? m[1] : s).trim().replace(/^.*\//, "");
}

function stripFrontmatter(text) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "").replace(/^\s+/, "");
}

function toNumber(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* Enter saves a modal (Cmd/Ctrl+Enter also works inside multi-line fields). */
function bindEnterToSave(modal, submit) {
  modal.scope.register([], "Enter", (evt) => {
    if (evt.isComposing) return;
    const t = evt.target;
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLButtonElement || t instanceof HTMLSelectElement) return;
    submit();
    return false;
  });
  modal.scope.register(["Mod"], "Enter", () => { submit(); return false; });
}

/* On phones the on-screen keyboard covers the bottom of the screen without resizing the page.
   Track the visible viewport so the popup shrinks to it, scrolls, and keeps the focused field in view. */
function keepAboveKeyboard(modal) {
  const vv = window.visualViewport;
  const fit = () => {
    if (!vv) return;
    const c = modal.containerEl, m = modal.modalEl;
    c.style.top = vv.offsetTop + "px";
    c.style.bottom = "auto";
    c.style.height = vv.height + "px";
    m.style.maxHeight = Math.max(200, vv.height - 16) + "px";
    m.style.overflowY = "auto";
    const active = document.activeElement;
    if (active && m.contains(active) && (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement)) {
      active.scrollIntoView({ block: "nearest" });
    }
  };
  const onFocus = (e) => {
    if (!(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)) return;
    setTimeout(() => { fit(); e.target.scrollIntoView({ block: "center", behavior: "smooth" }); }, 350);
  };
  fit();
  if (vv) { vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); }
  modal.modalEl.addEventListener("focusin", onFocus);
  const origClose = modal.onClose.bind(modal);
  modal.onClose = () => {
    if (vv) { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); }
    modal.modalEl.removeEventListener("focusin", onFocus);
    modal.containerEl.style.top = modal.containerEl.style.bottom = modal.containerEl.style.height = "";
    origClose();
  };
}

/* ---------- folder picking ---------- */

class FolderSuggest extends AbstractInputSuggest {
  constructor(app, inputEl) {
    super(app, inputEl);
    this.inputEl = inputEl;
  }
  getSuggestions(query) {
    const q = query.toLowerCase();
    return this.app.vault.getAllLoadedFiles()
      .filter((f) => f instanceof TFolder && !f.isRoot() && f.path.toLowerCase().includes(q))
      .slice(0, 50);
  }
  renderSuggestion(folder, el) { el.setText(folder.path); }
  selectSuggestion(folder) {
    this.inputEl.value = folder.path;
    this.inputEl.trigger("input");
    this.close();
  }
}

class FolderModal extends Modal {
  constructor(app, current, onSubmit) {
    super(app);
    this.value = current || "";
    this.onSubmit = onSubmit;
  }
  onOpen() {
    const { contentEl } = this;
    bindEnterToSave(this, () => this.submit());
    keepAboveKeyboard(this);
    contentEl.createEl("h3", { text: "Choose storage folder" });
    contentEl.createEl("p", {
      text: "All category and item notes are stored here. Pick an existing folder or type a new name; it is created if missing.",
      cls: "setting-item-description",
    });
    new Setting(contentEl).setName("Folder").addText((t) => {
      t.setPlaceholder("e.g. My Stuff").setValue(this.value).onChange((v) => (this.value = v));
      new FolderSuggest(this.app, t.inputEl);
    });
    new Setting(contentEl)
      .addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }
  async submit() {
    const path = normalizePath(this.value.trim());
    if (!this.value.trim() || path === "/" || path === ".") {
      new Notice("Please enter a folder name.");
      return;
    }
    this.close();
    await this.onSubmit(path);
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- confirm ---------- */

class ConfirmModal extends Modal {
  constructor(app, title, message, onConfirm, label) {
    super(app);
    this.title = title; this.message = message; this.onConfirm = onConfirm; this.label = label || "Delete";
  }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: this.title });
    contentEl.createEl("p", { text: this.message });
    new Setting(contentEl)
      .addButton((b) => b.setButtonText(this.label).setWarning().onClick(async () => {
        this.close();
        await this.onConfirm();
      }))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- category modal ---------- */

class CategoryModal extends Modal {
  constructor(plugin, existing) {
    super(plugin.app);
    this.plugin = plugin;
    this.existing = existing; // category object or null
    this.name = existing ? existing.name : "";
    this.notes = existing ? existing.notes : "";
  }
  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("mst-modal");
    bindEnterToSave(this, () => this.submit());
    keepAboveKeyboard(this);
    contentEl.createEl("h3", { text: this.existing ? "Edit category" : "New category" });
    new Setting(contentEl).setName("Name").addText((t) => {
      t.setValue(this.name).onChange((v) => (this.name = v));
      if (!this.existing) setTimeout(() => t.inputEl.focus(), 50);
    });
    const notesWrap = contentEl.createDiv({ cls: "mst-notes-field" });
    notesWrap.createEl("label", { text: "Notes" });
    const ta = notesWrap.createEl("textarea", { attr: { rows: "8", placeholder: "Notes about this category (Markdown supported)" } });
    ta.value = this.notes;
    ta.addEventListener("input", () => (this.notes = ta.value));
    new Setting(contentEl)
      .addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }
  async submit() {
    if (this.saving) return;
    this.saving = true;
    const ok = await this.plugin.saveCategory(this.existing, this.name, this.notes);
    this.saving = false;
    if (ok) this.close();
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- item modal ---------- */

class ItemModal extends Modal {
  constructor(plugin, existing, defaultCategory) {
    super(plugin.app);
    this.plugin = plugin;
    this.existing = existing; // item object or null
    this.data = existing
      ? { name: existing.name, category: existing.category, status: existing.status, quantity: existing.quantity ?? "", value: existing.value ?? "", location: existing.location || "", notes: existing.notes }
      : { name: "", category: defaultCategory || "", status: "Keep", quantity: 1, value: "", location: "", notes: "" };
  }
  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("mst-modal");
    bindEnterToSave(this, () => this.submit());
    keepAboveKeyboard(this);
    contentEl.createEl("h3", { text: this.existing ? "Edit item" : "New item" });
    const d = this.data;

    new Setting(contentEl).setName("Name").addText((t) => {
      t.setValue(d.name).onChange((v) => (d.name = v));
      if (!this.existing) setTimeout(() => t.inputEl.focus(), 50);
    });

    const cats = this.plugin.getCategories();
    new Setting(contentEl).setName("Category").addDropdown((dd) => {
      dd.addOption("", "Uncategorised");
      cats.forEach((c) => dd.addOption(c.name, c.name));
      if (d.category && !cats.some((c) => c.name === d.category)) dd.addOption(d.category, d.category);
      dd.setValue(d.category || "").onChange((v) => (d.category = v));
    });

    new Setting(contentEl).setName("Status").addDropdown((dd) => {
      STATUSES.forEach((st) => dd.addOption(st, st));
      dd.setValue(d.status).onChange((v) => (d.status = v));
    });

    new Setting(contentEl).setName("Quantity").addText((t) => {
      t.inputEl.type = "number"; t.inputEl.min = "0"; t.inputEl.inputMode = "numeric";
      t.setValue(String(d.quantity)).onChange((v) => (d.quantity = v));
    });
    new Setting(contentEl).setName(`Value each (${this.plugin.settings.currency})`).addText((t) => {
      t.inputEl.type = "number"; t.inputEl.step = "any"; t.inputEl.inputMode = "decimal";
      t.setValue(String(d.value)).onChange((v) => (d.value = v));
    });
    new Setting(contentEl).setName("Location").addText((t) =>
      t.setPlaceholder("e.g. Garage shelf 2").setValue(d.location).onChange((v) => (d.location = v)));

    const notesWrap = contentEl.createDiv({ cls: "mst-notes-field" });
    notesWrap.createEl("label", { text: "Notes" });
    const ta = notesWrap.createEl("textarea", { attr: { rows: "8", placeholder: "Notes about this item (Markdown supported)" } });
    ta.value = d.notes;
    ta.addEventListener("input", () => (d.notes = ta.value));

    const row = new Setting(contentEl);
    row.addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()));
    row.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
    if (this.existing) {
      row.addButton((b) => b.setButtonText("Open note").onClick(() => {
        this.close();
        this.app.workspace.getLeaf("tab").openFile(this.existing.file);
      }));
      row.addButton((b) => b.setButtonText("Delete").setWarning().onClick(() => {
        new ConfirmModal(this.app, "Delete item?", `"${this.existing.name}" will be moved to trash.`, async () => {
          await this.plugin.app.fileManager.trashFile(this.existing.file);
          this.close();
        }).open();
      }));
    }
  }
  async submit() {
    if (this.saving) return;
    this.saving = true;
    const ok = await this.plugin.saveItem(this.existing, this.data);
    this.saving = false;
    if (ok) this.close();
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- JSON import ---------- */

const IMPORT_EXAMPLE = `{
  "categories": [
    {
      "name": "Tools",
      "notes": "Optional category notes",
      "items": [
        { "name": "Cordless drill", "quantity": 1, "status": "Keep", "value": 120, "location": "Garage", "notes": "Optional" }
      ]
    }
  ]
}`;

class ImportModal extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
    this.text = "";
    this.plan = null;
  }
  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("mst-modal");
    keepAboveKeyboard(this);
    contentEl.createEl("h3", { text: "Import from JSON" });
    contentEl.createEl("p", {
      text: "Paste JSON, then press Preview. Importing REPLACES everything: all existing categories and items in your storage folder are moved to trash and only what is in the JSON is kept. Only \"name\" is required.",
      cls: "setting-item-description",
    });
    const wrap = contentEl.createDiv({ cls: "mst-notes-field" });
    this.ta = wrap.createEl("textarea", { attr: { rows: "12", placeholder: IMPORT_EXAMPLE, spellcheck: "false" } });
    this.ta.addClass("mst-code");
    this.ta.addEventListener("input", () => { this.text = this.ta.value; this.plan = null; this.renderPreview(); });
    this.previewEl = contentEl.createDiv({ cls: "mst-preview" });
    this.buttons = new Setting(contentEl);
    this.buttons.addButton((b) => b.setButtonText("Preview").onClick(() => this.doPreview()));
    this.importBtn = null;
    this.buttons.addButton((b) => {
      this.importBtn = b;
      b.setButtonText("Replace all & import").setCta().setDisabled(true).onClick(() => this.doImport());
    });
    this.buttons.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }
  doPreview() {
    this.plan = this.plugin.buildImportPlan(this.text);
    this.renderPreview();
  }
  renderPreview() {
    const el = this.previewEl;
    el.empty();
    const plan = this.plan;
    if (this.importBtn) this.importBtn.setDisabled(!(plan && !plan.fatal && plan.items.length + plan.newCategories.length > 0));
    if (!plan) return;
    if (plan.fatal) { el.createDiv({ text: plan.fatal, cls: "mst-error" }); return; }
    el.createDiv({ text: `Will create ${plan.newCategories.length} categor${plan.newCategories.length === 1 ? "y" : "ies"} and ${plan.items.length} item${plan.items.length === 1 ? "" : "s"}.`, cls: "mst-preview-summary" });
    if (plan.removeCategories + plan.removeItems > 0) {
      el.createDiv({ text: `Replaces what is there now: ${plan.removeCategories} existing categor${plan.removeCategories === 1 ? "y" : "ies"} and ${plan.removeItems} existing item${plan.removeItems === 1 ? "" : "s"} will be moved to trash.`, cls: "mst-error" });
    }
    if (plan.warnings.length) {
      const ul = el.createEl("ul", { cls: "mst-warnings" });
      plan.warnings.slice(0, 30).forEach((w) => ul.createEl("li", { text: w }));
      if (plan.warnings.length > 30) ul.createEl("li", { text: `…and ${plan.warnings.length - 30} more` });
    }
  }
  doImport() {
    if (!this.plan || this.plan.fatal) return;
    const run = async () => {
      this.importBtn.setDisabled(true);
      try {
        const res = await this.plugin.runImport(this.plan);
        new Notice(`Imported ${res.items} items in ${res.categories} categories.`);
        this.close();
      } catch (e) {
        console.error(e);
        new Notice("Import failed: " + e.message);
        this.importBtn.setDisabled(false);
      }
    };
    const { removeCategories: rc, removeItems: ri } = this.plan;
    if (rc + ri === 0) { run(); return; }
    new ConfirmModal(this.app, "Replace everything?",
      `${rc} categories and ${ri} items currently in your storage folder will be moved to trash, then the JSON is imported.`,
      run, "Replace").open();
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- dashboard view ---------- */

class StuffView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.selected = "__all__"; // "__all__", "__none__" (uncategorised) or category name
    this.search = "";
    this.sort = "name";
    this.statusFilter = "__any__";
    this.renderToken = 0;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "My Stuff"; }
  getIcon() { return "package"; }

  async onOpen() {
    this.contentEl.addClass("mst-view");
    // Phones hide the ribbon, so expose quick actions in the view header too.
    this.addAction("plus", "Add item", () => new ItemModal(this.plugin, null, this.currentCategory() ? this.currentCategory().name : "").open());
    this.addAction("upload", "Import from JSON", () => new ImportModal(this.plugin).open());
    await this.refresh();
  }
  async onClose() { this.contentEl.empty(); }

  async refresh() {
    const token = ++this.renderToken;
    const root = this.contentEl;
    if (!this.plugin.getRootPath()) {
      root.empty();
      this.renderSetup(root);
      return;
    }
    const categories = this.plugin.getCategories();
    const items = this.plugin.getItems();
    await Promise.all([
      ...categories.map(async (c) => (c.notes = await this.plugin.readNotes(c.file))),
      ...items.map(async (i) => (i.notes = await this.plugin.readNotes(i.file))),
    ]);
    if (token !== this.renderToken) return; // a newer refresh superseded this one

    const names = new Set(categories.map((c) => c.name));
    items.forEach((i) => { if (i.category && !names.has(i.category)) i.category = ""; });
    if (this.selected !== "__all__" && this.selected !== "__none__" && !names.has(this.selected)) this.selected = "__all__";

    this.categories = categories;
    this.items = items;
    root.empty();
    const layout = root.createDiv({ cls: "mst-layout" });
    this.renderSidebar(layout.createDiv({ cls: "mst-sidebar" }));
    const main = layout.createDiv({ cls: "mst-main" });
    this.renderMain(main);
  }

  renderSetup(el) {
    const box = el.createDiv({ cls: "mst-setup" });
    setIcon(box.createDiv({ cls: "mst-setup-icon" }), "folder-open");
    box.createEl("h2", { text: "Welcome to My Stuff Tracker" });
    box.createEl("p", { text: "Choose a folder where your category and item notes will be stored." });
    const btn = box.createEl("button", { text: "Choose folder", cls: "mod-cta" });
    btn.addEventListener("click", () => this.plugin.promptForFolder());
  }

  countFor(key) {
    if (key === "__all__") return this.items.length;
    if (key === "__none__") return this.items.filter((i) => !i.category).length;
    return this.items.filter((i) => i.category === key).length;
  }

  renderSidebar(el) {
    const head = el.createDiv({ cls: "mst-sidebar-head" });
    head.createSpan({ text: "Categories", cls: "mst-sidebar-title" });
    const tools = head.createDiv({ cls: "mst-sidebar-tools" });
    const imp = tools.createEl("button", { cls: "mst-icon-btn clickable-icon", attr: { "aria-label": "Import JSON" } });
    setIcon(imp, "upload");
    imp.addEventListener("click", () => new ImportModal(this.plugin).open());
    const add = tools.createEl("button", { cls: "mst-icon-btn clickable-icon", attr: { "aria-label": "New category" } });
    setIcon(add, "plus");
    add.addEventListener("click", () => new CategoryModal(this.plugin, null).open());

    const list = el.createDiv({ cls: "mst-cat-list" });
    const entry = (key, label, icon) => {
      const row = list.createDiv({ cls: "mst-cat" + (this.selected === key ? " is-active" : "") });
      setIcon(row.createSpan({ cls: "mst-cat-icon" }), icon);
      row.createSpan({ text: label, cls: "mst-cat-name" });
      row.createSpan({ text: String(this.countFor(key)), cls: "mst-cat-count" });
      row.addEventListener("click", () => { this.selected = key; this.search = ""; this.refresh(); });
    };
    entry("__all__", "All items", "layout-grid");
    this.categories.forEach((c) => entry(c.name, c.name, "folder"));
    if (this.countFor("__none__") > 0) entry("__none__", "Uncategorised", "help-circle");
  }

  currentCategory() {
    return this.categories.find((c) => c.name === this.selected) || null;
  }

  renderMain(el) {
    const cat = this.currentCategory();
    const title = cat ? cat.name : this.selected === "__none__" ? "Uncategorised" : "All my stuff";

    const header = el.createDiv({ cls: "mst-header" });
    header.createEl("h2", { text: title });
    const actions = header.createDiv({ cls: "mst-actions" });
    const addItem = actions.createEl("button", { text: "Add item", cls: "mod-cta" });
    addItem.addEventListener("click", () => {
      if (this.categories.length === 0) new Notice("Tip: create a category first (+ in the sidebar).");
      new ItemModal(this.plugin, null, cat ? cat.name : "").open();
    });
    if (cat) {
      const edit = actions.createEl("button", { text: "Edit category" });
      edit.addEventListener("click", () => new CategoryModal(this.plugin, cat).open());
      const open = actions.createEl("button", { text: "Open note" });
      open.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(cat.file));
      const del = actions.createEl("button", { text: "Delete", cls: "mod-warning" });
      del.addEventListener("click", () => {
        const n = this.countFor(cat.name);
        const msg = n
          ? `"${cat.name}" will be moved to trash. Its ${n} item(s) are kept and become uncategorised.`
          : `"${cat.name}" will be moved to trash.`;
        new ConfirmModal(this.app, "Delete category?", msg, () => this.plugin.deleteCategory(cat)).open();
      });
    }

    if (cat && cat.notes.trim()) {
      const notes = el.createDiv({ cls: "mst-cat-notes" });
      MarkdownRenderer.render(this.app, cat.notes, notes, cat.file.path, this);
    }

    const scoped = this.items.filter((i) =>
      this.selected === "__all__" ? true : this.selected === "__none__" ? !i.category : i.category === this.selected);
    const cur = this.plugin.settings.currency;
    const totalQty = scoped.reduce((s, i) => s + (i.quantity ?? 1), 0);
    const totalVal = scoped.reduce((s, i) => s + (i.value ?? 0) * (i.quantity ?? 1), 0);
    const stats = el.createDiv({ cls: "mst-stats" });
    const stat = (label, value) => {
      const s = stats.createDiv({ cls: "mst-stat" });
      s.createDiv({ text: value, cls: "mst-stat-value" });
      s.createDiv({ text: label, cls: "mst-stat-label" });
    };
    stat("Items", String(scoped.length));
    stat("Total quantity", String(totalQty));
    stat("Est. value", cur + totalVal.toLocaleString(undefined, { maximumFractionDigits: 2 }));
    const undecided = scoped.filter((i) => i.status === "To confirm" || i.status === "To decide").length;
    if (undecided) stat("Needs a decision", String(undecided));
    if (this.selected === "__all__") stat("Categories", String(this.categories.length));

    const bar = el.createDiv({ cls: "mst-toolbar" });
    const search = bar.createEl("input", { type: "search", placeholder: "Search items…", cls: "mst-search" });
    search.value = this.search;
    const statusSel = bar.createEl("select", { cls: "dropdown" });
    [["__any__", "All statuses"], ...STATUSES.map((x) => [x, x])].forEach(([v, l]) => {
      const o = statusSel.createEl("option", { text: l, value: v });
      if (v === this.statusFilter) o.selected = true;
    });
    const sortSel = bar.createEl("select", { cls: "dropdown" });
    [["name", "Name"], ["value", "Value (high first)"], ["quantity", "Quantity"], ["recent", "Recently edited"]].forEach(([v, l]) => {
      const o = sortSel.createEl("option", { text: l, value: v });
      if (v === this.sort) o.selected = true;
    });
    const grid = el.createDiv({ cls: "mst-grid" });
    const draw = () => this.renderGrid(grid, scoped);
    search.addEventListener("input", () => { this.search = search.value; draw(); });
    statusSel.addEventListener("change", () => { this.statusFilter = statusSel.value; draw(); });
    sortSel.addEventListener("change", () => { this.sort = sortSel.value; draw(); });
    draw();
  }

  renderGrid(grid, scoped) {
    grid.empty();
    const q = this.search.trim().toLowerCase();
    let list = scoped.filter((i) =>
      (this.statusFilter === "__any__" || i.status === this.statusFilter) &&
      (!q || [i.name, i.category, i.location, i.notes].some((s) => (s || "").toLowerCase().includes(q))));
    const sorters = {
      name: (a, b) => a.name.localeCompare(b.name),
      value: (a, b) => (b.value ?? -1) - (a.value ?? -1),
      quantity: (a, b) => (b.quantity ?? 0) - (a.quantity ?? 0),
      recent: (a, b) => b.file.stat.mtime - a.file.stat.mtime,
    };
    list = list.sort(sorters[this.sort] || sorters.name);

    if (list.length === 0) {
      grid.createDiv({ cls: "mst-empty", text: scoped.length ? "No items match your search." : "No items yet. Use “Add item” to create one." });
      return;
    }
    const cur = this.plugin.settings.currency;
    const hasValue = list.some((i) => i.value !== null);
    grid.toggleClass("has-value", hasValue);
    const head = grid.createDiv({ cls: "mst-row mst-row-head" });
    ["Item", "Category", "Status", "Qty"].forEach((t) => head.createDiv({ text: t, cls: "mst-col" }));
    if (hasValue) head.createDiv({ text: "Value", cls: "mst-col mst-col-value" });
    for (const item of list) {
      const row = grid.createDiv({ cls: "mst-row" });
      const main = row.createDiv({ cls: "mst-col mst-col-name" });
      main.createDiv({ text: item.name, cls: "mst-row-title" });
      const sub = [];
      if (item.location) sub.push(item.location);
      if (item.notes.trim()) {
        const preview = item.notes.trim().replace(/\s+/g, " ");
        sub.push(preview.length > 100 ? preview.slice(0, 100) + "…" : preview);
      }
      if (sub.length) main.createDiv({ text: sub.join(" · "), cls: "mst-row-sub" });
      const cat = row.createDiv({ cls: "mst-col mst-col-cat" });
      cat.setText(item.category || "Uncategorised");
      const st = row.createDiv({ cls: "mst-col mst-col-status" });
      st.createSpan({ text: item.status, cls: "mst-pill mst-status-" + item.status.toLowerCase().replace(/\s+/g, "-") });
      row.createDiv({ cls: "mst-col mst-col-qty", text: item.quantity !== null ? String(item.quantity) : "–" });
      if (hasValue) {
        row.createDiv({ cls: "mst-col mst-col-value", text: item.value !== null ? `${cur}${item.value.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "–" });
      }
      row.addEventListener("click", () => new ItemModal(this.plugin, item).open());
    }
  }
}

/* ---------- settings tab ---------- */

class StuffSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Storage folder")
      .setDesc("Folder holding all category and item notes (Categories/ and Items/ subfolders are created inside it).")
      .addText((t) => {
        t.setPlaceholder("e.g. My Stuff").setValue(this.plugin.settings.folder);
        new FolderSuggest(this.app, t.inputEl);
        t.onChange(async (v) => {
          this.plugin.settings.folder = v.trim() ? normalizePath(v.trim()) : "";
          await this.plugin.saveSettings();
        });
        t.inputEl.addEventListener("blur", () => this.plugin.ensureFolders().then(() => this.plugin.refreshViews()));
      });
    new Setting(containerEl)
      .setName("Currency symbol")
      .addText((t) => t.setValue(this.plugin.settings.currency).onChange(async (v) => {
        this.plugin.settings.currency = v;
        await this.plugin.saveSettings();
        this.plugin.refreshViews();
      }));
  }
}

/* ---------- plugin ---------- */

module.exports = class MyStuffTrackerPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.registerView(VIEW_TYPE, (leaf) => new StuffView(leaf, this));
    this.addRibbonIcon("package", "Open My Stuff Tracker", () => this.activateView());
    this.addCommand({ id: "open-dashboard", name: "Open dashboard", callback: () => this.activateView() });
    this.addCommand({ id: "new-item", name: "Add item", callback: async () => {
      if (!(await this.requireFolder())) return;
      new ItemModal(this, null, "").open();
    } });
    this.addCommand({ id: "new-category", name: "Add category", callback: async () => {
      if (!(await this.requireFolder())) return;
      new CategoryModal(this, null).open();
    } });
    this.addCommand({ id: "import-json", name: "Import from JSON", callback: async () => {
      if (!(await this.requireFolder())) return;
      new ImportModal(this).open();
    } });
    this.addSettingTab(new StuffSettingTab(this.app, this));

    const onChange = (file) => { if (this.isInRoot(file)) this.queueRefresh(); };
    this.registerEvent(this.app.vault.on("create", onChange));
    this.registerEvent(this.app.vault.on("delete", onChange));
    this.registerEvent(this.app.vault.on("rename", (file, old) => {
      if (this.isInRoot(file) || this.isInRoot({ path: old })) this.queueRefresh();
    }));
    this.registerEvent(this.app.metadataCache.on("changed", onChange));
  }

  onunload() { clearTimeout(this.refreshTimer); }

  async loadSettings() { this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()); }
  async saveSettings() { await this.saveData(this.settings); }

  getRootPath() { return this.settings.folder ? normalizePath(this.settings.folder) : ""; }
  isInRoot(file) {
    const root = this.getRootPath();
    return !!root && !!file && typeof file.path === "string" && file.path.startsWith(root + "/");
  }

  async ensureFolder(path) {
    if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.createFolder(path);
  }
  async ensureFolders() {
    const root = this.getRootPath();
    if (!root) return;
    await this.ensureFolder(root);
    await this.ensureFolder(`${root}/Categories`);
    await this.ensureFolder(`${root}/Items`);
  }

  async requireFolder() {
    if (this.getRootPath()) return true;
    this.promptForFolder();
    return false;
  }
  promptForFolder() {
    new FolderModal(this.app, this.settings.folder, async (path) => {
      this.settings.folder = path;
      await this.saveSettings();
      try { await this.ensureFolders(); } catch (e) { new Notice("Could not create folder: " + e.message); }
      this.refreshViews();
    }).open();
  }

  /* views */
  async activateView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }
  queueRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refreshViews(), 300);
  }
  refreshViews() {
    this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach((l) => l.view instanceof StuffView && l.view.refresh());
  }

  /* data access */
  fmOf(file) { return this.app.metadataCache.getFileCache(file)?.frontmatter || null; }

  getCategories() {
    const root = this.getRootPath();
    if (!root) return [];
    return this.app.vault.getMarkdownFiles()
      .filter((f) => this.isInRoot(f) && this.fmOf(f)?.type === CAT_TYPE)
      .map((f) => ({ file: f, name: f.basename, notes: "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getItems() {
    const root = this.getRootPath();
    if (!root) return [];
    return this.app.vault.getMarkdownFiles()
      .filter((f) => this.isInRoot(f) && this.fmOf(f)?.type === ITEM_TYPE)
      .map((f) => {
        const fm = this.fmOf(f);
        return {
          file: f, name: f.basename, notes: "",
          category: parseLink(fm.category),
          status: STATUSES.includes(fm.status) ? fm.status : "Keep",
          quantity: toNumber(fm.quantity),
          value: toNumber(fm.value),
          location: fm.location ? String(fm.location) : "",
        };
      });
  }

  async readNotes(file) {
    return stripFrontmatter(await this.app.vault.cachedRead(file)).trim();
  }

  uniquePath(dir, name, ignore) {
    let path = normalizePath(`${dir}/${name}.md`);
    let n = 2;
    while (true) {
      const existing = this.app.vault.getAbstractFileByPath(path);
      if (!existing || existing === ignore) return path;
      path = normalizePath(`${dir}/${name} (${n++}).md`);
    }
  }

  async setBody(file, notes) {
    await this.app.vault.process(file, (content) => {
      const m = content.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/);
      const fm = m ? m[0].replace(/\s*$/, "\n") : "";
      return fm + (notes.trim() ? "\n" + notes.trim() + "\n" : "");
    });
  }


  /* bulk import */
  buildImportPlan(text) {
    const plan = { fatal: "", newCategories: [], removeCategories: this.getCategories().length, removeItems: this.getItems().length, items: [], warnings: [] };
    let data;
    try { data = JSON.parse(text); } catch (e) { plan.fatal = "That is not valid JSON: " + e.message; return plan; }
    const cats = Array.isArray(data) ? data : data && Array.isArray(data.categories) ? data.categories : null;
    if (!cats) { plan.fatal = 'Expected {"categories": [...]} (or a top-level array of categories).'; return plan; }

    const planned = new Map(); // lower -> final name
    cats.forEach((c, ci) => {
      const cname = sanitizeName(c && c.name);
      if (!cname) { plan.warnings.push(`Category #${ci + 1} has no name; skipped with its items.`); return; }
      const key = cname.toLowerCase();
      let finalName = planned.get(key);
      if (!finalName) {
        finalName = cname;
        planned.set(key, cname);
        plan.newCategories.push({ name: cname, notes: typeof c.notes === "string" ? c.notes : "" });
      }
      const items = Array.isArray(c.items) ? c.items : [];
      items.forEach((it, ii) => {
        const iname = sanitizeName(it && it.name);
        if (!iname) { plan.warnings.push(`${cname}: item #${ii + 1} has no name; skipped.`); return; }
        let status = "Keep";
        if (it.status !== undefined) {
          const match = STATUSES.find((x) => x.toLowerCase() === String(it.status).toLowerCase());
          if (match) status = match; else plan.warnings.push(`${iname}: unknown status "${it.status}", using Keep.`);
        }
        const qty = toNumber(it.quantity), val = toNumber(it.value);
        if (it.quantity !== undefined && it.quantity !== "" && qty === null) plan.warnings.push(`${iname}: quantity "${it.quantity}" is not a number; ignored.`);
        if (it.value !== undefined && it.value !== "" && val === null) plan.warnings.push(`${iname}: value "${it.value}" is not a number; ignored.`);
        plan.items.push({
          name: iname, category: finalName, status, quantity: qty, value: val,
          location: it.location ? String(it.location) : "", notes: typeof it.notes === "string" ? it.notes : "",
        });
      });
    });
    return plan;
  }

  async runImport(plan) {
    await this.ensureFolders();
    const root = this.getRootPath();
    for (const f of [...this.getItems().map((i) => i.file), ...this.getCategories().map((c) => c.file)]) {
      await this.app.fileManager.trashFile(f);
    }
    for (const c of plan.newCategories) {
      await this.app.vault.create(this.uniquePath(`${root}/Categories`, c.name),
        `---\ntype: ${CAT_TYPE}\n---\n${c.notes.trim() ? "\n" + c.notes.trim() + "\n" : ""}`);
    }
    for (const it of plan.items) {
      const lines = ["---", `type: ${ITEM_TYPE}`, `status: ${JSON.stringify(it.status)}`];
      if (it.category) lines.push(`category: ${JSON.stringify(`[[${it.category}]]`)}`);
      if (it.quantity !== null) lines.push(`quantity: ${it.quantity}`);
      if (it.value !== null) lines.push(`value: ${it.value}`);
      if (it.location.trim()) lines.push(`location: ${JSON.stringify(it.location.trim())}`);
      lines.push("---", "");
      const body = it.notes.trim() ? "\n" + it.notes.trim() + "\n" : "";
      await this.app.vault.create(this.uniquePath(`${root}/Items`, it.name), lines.join("\n") + body);
    }
    return { items: plan.items.length, categories: plan.newCategories.length };
  }

  /* category operations */
  async saveCategory(existing, rawName, notes) {
    const name = sanitizeName(rawName);
    if (!name) { new Notice("Please enter a name."); return false; }
    const clash = this.getCategories().find((c) => c.name.toLowerCase() === name.toLowerCase() && c.file !== existing?.file);
    if (clash) { new Notice("A category with that name already exists."); return false; }
    try {
      await this.ensureFolders();
      const dir = `${this.getRootPath()}/Categories`;
      if (!existing) {
        const path = this.uniquePath(dir, name);
        await this.app.vault.create(path, `---\ntype: ${CAT_TYPE}\n---\n${notes.trim() ? "\n" + notes.trim() + "\n" : ""}`);
      } else {
        let file = existing.file;
        if (name !== existing.name) {
          const affected = this.getItems().filter((i) => i.category === existing.name);
          await this.app.fileManager.renameFile(file, this.uniquePath(dir, name, file));
          for (const i of affected) {
            await this.app.fileManager.processFrontMatter(i.file, (fm) => { fm.category = `[[${file.basename}]]`; });
          }
        }
        await this.setBody(file, notes);
      }
      return true;
    } catch (e) {
      console.error(e);
      new Notice("Could not save category: " + e.message);
      return false;
    }
  }

  async deleteCategory(cat) {
    for (const i of this.getItems().filter((x) => x.category === cat.name)) {
      await this.app.fileManager.processFrontMatter(i.file, (fm) => { delete fm.category; });
    }
    await this.app.fileManager.trashFile(cat.file);
  }

  /* item operations */
  async saveItem(existing, d) {
    const name = sanitizeName(d.name);
    if (!name) { new Notice("Please enter a name."); return false; }
    const qty = toNumber(d.quantity);
    const val = toNumber(d.value);
    const apply = (fm) => {
      fm.type = ITEM_TYPE;
      fm.status = STATUSES.includes(d.status) ? d.status : "Keep";
      if (d.category) fm.category = `[[${d.category}]]`; else delete fm.category;
      if (qty !== null) fm.quantity = qty; else delete fm.quantity;
      if (val !== null) fm.value = val; else delete fm.value;
      if (d.location.trim()) fm.location = d.location.trim(); else delete fm.location;
    };
    try {
      await this.ensureFolders();
      const dir = `${this.getRootPath()}/Items`;
      let file;
      if (!existing) {
        file = await this.app.vault.create(this.uniquePath(dir, name), `---\ntype: ${ITEM_TYPE}\n---\n`);
      } else {
        file = existing.file;
        if (name !== existing.name) {
          await this.app.fileManager.renameFile(file, this.uniquePath(file.parent.path, name, file));
        }
      }
      await this.app.fileManager.processFrontMatter(file, apply);
      await this.setBody(file, d.notes);
      return true;
    } catch (e) {
      console.error(e);
      new Notice("Could not save item: " + e.message);
      return false;
    }
  }
};
