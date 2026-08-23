const {
	Plugin,
	PluginSettingTab,
	Setting,
	Notice,
	ItemView,
	Modal,
	MarkdownView,
	TFile,
	TFolder,
	moment,
	debounce,
} = require("obsidian");

const VIEW_TYPE = "ebbinghaus-review-view";
const DEFAULT_INTERVALS = [1, 2, 4, 7, 15];

function dateKey(d) {
	return moment(d).format("YYYY-MM-DD");
}

function defaultData() {
	return {
		version: 2,
		config: {
			folders: [],
			files: [],
			headingLevel: 2,
			intervals: DEFAULT_INTERVALS.slice(),
			notifyOnLoad: true,
		},
		points: {},
	};
}

class EbbinghausPlugin extends Plugin {
	async onload() {
		try {
			await this._onload();
		} catch (e) {
			console.error("[Ebbinghaus] onload error:", e);
			new Notice("Ebbinghaus 插件加载错误：" + (e && e.message ? e.message : String(e)));
		}
	}

	async _onload() {
		const loaded = await this.loadPersistedData();
		this.data = Object.assign(defaultData(), loaded || {});
		this.data.config = Object.assign(defaultData().config, this.data.config || {});
		if (!this.data.points) this.data.points = {};
		if (!Array.isArray(this.data.config.folders)) this.data.config.folders = [];
		if (!Array.isArray(this.data.config.files)) this.data.config.files = [];
		if (typeof this.data.config.folder === "string" && this.data.config.folder.trim() && !this.data.config.folders.length) {
			this.data.config.folders = [this.data.config.folder.trim()];
		}
		if (!Array.isArray(this.data.config.intervals) || this.data.config.intervals.length === 0) {
			this.data.config.intervals = DEFAULT_INTERVALS.slice();
		}
		this.settings = this.data.config;
		if (loaded == null) console.info("[Ebbinghaus] 未找到已保存的数据，将从零开始");
		this.migrateData();
		await this.persist();

		this.registerView(VIEW_TYPE, (leaf) => new EbbinghausView(leaf, this));

		this.addRibbonIcon("book-marked", "Ebbinghaus 复习助手", () => this.activateView());

		this.statusBarItem = this.addStatusBarItem();
		try {
			this.statusBarItem.setTooltip("Ebbinghaus 复习助手");
			this.statusBarItem.onClickEvent(() => this.activateView());
		} catch (err) {
			this.statusBarItem.addClass("ebh-statusbar");
			this.statusBarItem.addEventListener("click", () => this.activateView());
		}

		this.addCommand({
			id: "open-review-view",
			name: "打开复习面板",
			callback: () => this.activateView(),
		});
		this.addCommand({
			id: "scan-now",
			name: "立即扫描知识点",
			callback: () => this.scan(true),
		});

		this.addSettingTab(new EbbinghausSettingTab(this.app, this));

		this.vaultReady = false;
		const debouncedScan = debounce((src) => this.scan(false, src), 800, true);
		this.registerEvent(this.app.vault.on("create", (f) => {
			if (f instanceof TFile && f.extension === "md") debouncedScan("create");
		}));
		this.registerEvent(this.app.vault.on("rename", () => debouncedScan("rename")));
		this.registerEvent(this.app.vault.on("delete", () => debouncedScan("delete")));

		const openFiles = new Set();
		const syncOpen = () => {
			const current = new Set(
				this.app.workspace
					.getLeavesOfType("markdown")
					.map((l) => (l.view && l.view.file ? l.view.file.path : null))
					.filter(Boolean)
			);
			let closed = false;
			for (const p of openFiles) {
				if (!current.has(p)) closed = true;
			}
			openFiles.clear();
			for (const p of current) openFiles.add(p);
			if (closed) debouncedScan("layout-change/关闭文件");
		};
		this.registerEvent(this.app.workspace.on("layout-change", syncOpen));

		this.registerEvent(this.app.metadataCache.on("resolved", () => {
			this.vaultReady = true;
			if (!this._cacheResolvedHandled) {
				this._cacheResolvedHandled = true;
				debouncedScan("metadataCache-resolved");
			}
		}));
		this.app.workspace.onLayoutReady(() => {
			this.vaultReady = true;
			syncOpen();
		});

		this.registerInterval(window.setInterval(() => this.refresh(), 60 * 1000));

		await this.scan(false);
		this.repairFirstSeen();
		await this.persist();
		if (this.settings.notifyOnLoad) {
			const n = this.dueCount();
			if (n > 0) new Notice(`Ebbinghaus：有 ${n} 个知识点需要复习`);
		}
		this.refresh();
	}

	onunload() {
		this.scan(false);
		this.app.workspace.detachLeavesOfType(VIEW_TYPE);
	}

	async loadPersistedData() {
		const path = `.obsidian/plugins/${this.manifest.id}/data.json`;
		const adapter = this.app.vault.adapter;
		if (adapter) {
			try {
				if (await adapter.exists(path)) {
					const data = JSON.parse(await adapter.read(path));
					const sample = data.points ? Object.values(data.points)[0] : null;
					console.info(
						`[Ebbinghaus] 从 data.json 读取成功，points=${data.points ? Object.keys(data.points).length : 0}，firstSeen示例=${sample ? sample.firstSeen : "无"}`
					);
					return data;
				}
				console.warn("[Ebbinghaus] data.json 不存在，将从零开始");
			} catch (e) {
				console.warn("[Ebbinghaus] 读取 data.json 失败:", e);
			}
		}
		try {
			const loaded = await this.loadData();
			if (loaded && typeof loaded === "object" && Object.keys(loaded).length) {
				console.info(
					`[Ebbinghaus] loadData 兜底成功，points=${loaded.points ? Object.keys(loaded.points).length : 0}`
				);
				return loaded;
			}
			console.warn("[Ebbinghaus] loadData 也返回空");
		} catch (e) {
			console.warn("[Ebbinghaus] loadData 出错:", e);
		}
		return null;
	}

	async persist() {
		try {
			await this.saveData(this.data);
		} catch (e) {
			console.error("[Ebbinghaus] 保存失败:", e);
			new Notice("Ebbinghaus：保存失败：" + (e && e.message ? e.message : String(e)));
		}
	}

	migrateData() {
		const d = this.data;
		const hasV1Fields =
			typeof d.config.folder === "string" ||
			Object.values(d.points || {}).some((p) => typeof p.anchor === "string");
		if (hasV1Fields || !d.version || d.version < 2) {
			for (const p of Object.values(d.points || {})) {
				if (typeof p.firstSeen !== "string" && typeof p.anchor === "string") {
					p.firstSeen = p.anchor;
				}
				delete p.anchor;
				if (!Array.isArray(p.history)) p.history = [];
			}
			delete d.config.folder;
			d.version = 2;
		}
		for (const p of Object.values(d.points || {})) {
			if (!Array.isArray(p.history)) p.history = [];
			if (!Array.isArray(p.stages)) p.stages = new Array(this.settings.intervals.length).fill(false);
		}
	}

	// 一次性数据修复：把被错误重置为 08-02 的首次记录日期恢复为 08-01
	repairFirstSeen() {
		const d = this.data;
		if (d.firstSeenRepaired === true) return;
		const repairs = {
			"编程语言/C++/左右值引用、万能引用相关.md::左值、右值和将亡值": "2026-08-01",
			"编程语言/C++/左右值引用、万能引用相关.md::左值引用、右值引用和万能引用": "2026-08-01",
			"编程语言/C++/左右值引用、万能引用相关.md::完美转发": "2026-08-01",
		};
		let changed = false;
		for (const [key, target] of Object.entries(repairs)) {
			const p = d.points && d.points[key];
			if (p && (!p.firstSeen || p.firstSeen > target) && (!Array.isArray(p.history) || p.history.length === 0)) {
				p.firstSeen = target;
				changed = true;
			}
		}
		if (changed) {
			d.firstSeenRepaired = true;
			console.info("[Ebbinghaus] 已修复 3 个知识点的首次记录日期为 2026-08-01");
		}
	}

	async activateView() {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		workspace.revealLeaf(leaf);
	}

	// ---------- 数据 ----------

	keyFor(filePath, heading) {
		return filePath + "::" + heading;
	}

	intervalAt(idx) {
		return this.settings.intervals[idx] ?? DEFAULT_INTERVALS[idx];
	}

	dueDate(point, idx) {
		if (idx === 0) {
			return moment(point.firstSeen, "YYYY-MM-DD").add(this.intervalAt(0), "days").startOf("day");
		}
		const last = Array.isArray(point.history) && point.history.length
			? point.history[point.history.length - 1]
			: point.firstSeen;
		const gap = this.intervalAt(idx) - this.intervalAt(idx - 1);
		return moment(last, "YYYY-MM-DD").add(gap, "days").startOf("day");
	}

	reviewCount(point) {
		return Array.isArray(point.history) ? point.history.length : 0;
	}

	currentStage(point) {
		return point.stages.findIndex((s) => !s);
	}

	isDue(point) {
		const idx = this.currentStage(point);
		if (idx < 0) return false;
		const today = moment().startOf("day");
		return !this.dueDate(point, idx).isAfter(today);
	}

	isMastered(point) {
		return point.stages.length > 0 && point.stages.every(Boolean);
	}

	isInScope(path) {
		const folders = this.settings.folders || [];
		const files = this.settings.files || [];
		if (!folders.length && !files.length) return true;
		for (const f of folders) {
			if (f && (path === f || path.startsWith(f + "/"))) return true;
		}
		return files.includes(path);
	}

	vaultFolderList() {
		return this.app.vault
			.getAllLoadedFiles()
			.filter((f) => f instanceof TFolder)
			.map((f) => ({ path: f.path, display: f.path || "（根目录）" }))
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	vaultMarkdownFiles() {
		return this.app.vault
			.getMarkdownFiles()
			.map((f) => ({ path: f.path, display: f.path }))
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	// ---------- 扫描 ----------

	async scan(verbose, source) {
		const today = dateKey();
		const files = this.app.vault.getMarkdownFiles().filter((f) => this.isInScope(f.path));
		const seen = new Set();
		let added = 0;
		let total = 0;

		console.info(`[Ebbinghaus] 扫描触发：${source || "手动/退出"}`);

		for (const file of files) {
			const headings = await this.headingsOf(file);
			for (const heading of headings) {
				if (!heading) continue;
				total++;
				const key = this.keyFor(file.path, heading);
				seen.add(key);
				if (!this.data.points[key]) {
					this.data.points[key] = {
						file: file.path,
						heading,
						firstSeen: today,
						stages: new Array(this.settings.intervals.length).fill(false),
						history: [],
					};
					added++;
				} else {
					this.data.points[key].missing = false;
				}
			}
		}

		for (const key of Object.keys(this.data.points)) {
			const p = this.data.points[key];
			if (!this.isInScope(p.file)) {
				delete this.data.points[key];
				continue;
			}
			const file = this.app.vault.getAbstractFileByPath(p.file);
			if (!(file instanceof TFile)) {
				if (this.vaultReady) p.missing = true;
				continue;
			}
			if (!seen.has(key)) p.missing = true;
		}

		if (added > 0) {
			console.info(`[Ebbinghaus] 扫描新增 ${added} 个知识点（新增日期=${today}）`);
		}
		await this.persist();
		this.refresh();
		if (verbose) {
			new Notice(`扫描完成：共 ${total} 个知识点，新增 ${added} 个`);
		}
	}

	async headingsOf(file) {
		const level = this.settings.headingLevel;
		const cache = this.app.metadataCache.getFileCache(file);
		if (cache && Array.isArray(cache.headings)) {
			return cache.headings.filter((h) => h.level === level).map((h) => (h.heading || "").trim());
		}
		const text = await this.app.vault.cachedRead(file);
		const re = new RegExp(`^#{${level}}\\s+(.+)$`, "gm");
		const out = [];
		let m;
		while ((m = re.exec(text))) out.push(m[1].trim());
		return out;
	}

	// ---------- 操作 ----------

	async completeStage(key) {
		const point = this.data.points[key];
		if (!point) return;
		const idx = this.currentStage(point);
		if (idx >= 0) {
			point.stages[idx] = true;
			if (!Array.isArray(point.history)) point.history = [];
			point.history.push(dateKey());
		}
		point.missing = false;
		await this.persist();
		if (idx >= 0 && this.isMastered(point)) {
			new Notice(`「${point.heading}」已完成全部复习`);
		}
		this.refresh();
	}

	async resetPoint(key) {
		const point = this.data.points[key];
		if (!point) return;
		point.firstSeen = dateKey();
		point.stages = new Array(this.settings.intervals.length).fill(false);
		point.history = [];
		point.missing = false;
		await this.persist();
		this.refresh();
	}

	allHeadingOptions() {
		const options = [];
		for (const file of this.app.vault.getMarkdownFiles().filter((f) => this.isInScope(f.path))) {
			const cache = this.app.metadataCache.getFileCache(file);
			if (!cache || !Array.isArray(cache.headings)) continue;
			for (const h of cache.headings.filter((x) => x.level === this.settings.headingLevel)) {
				const heading = (h.heading || "").trim();
				if (!heading) continue;
				const k = this.keyFor(file.path, heading);
				if (!options.some((o) => o.key === k)) {
					options.push({ key: k, display: `${file.path} › ${heading}` });
				}
			}
		}
		return options.sort((a, b) => a.display.localeCompare(b.display));
	}

	async redirectPoint(key) {
		const point = this.data.points[key];
		if (!point) return;
		const options = this.allHeadingOptions();
		if (!options.length) {
			new Notice("当前扫描范围内没有可重定向的标题");
			return;
		}
		new HeadingPickerModal(
			this.app,
			`将「${point.heading}」重定向到…`,
			options,
			async (targetKey) => {
				if (targetKey === key) return;
				const existing = this.data.points[targetKey];
				if (existing) {
					existing.firstSeen =
						point.firstSeen && (!existing.firstSeen || point.firstSeen < existing.firstSeen)
							? point.firstSeen
							: existing.firstSeen;
					const len = Math.max(existing.stages.length, point.stages.length);
					existing.stages = Array.from({ length: len }, (_, i) =>
						Boolean(existing.stages[i]) || Boolean(point.stages[i])
					);
					existing.history = [
						...new Set([...(existing.history || []), ...(point.history || [])]),
					].sort();
					if (!existing.previousHeading && point.heading && point.heading !== existing.heading) {
						existing.previousHeading = point.heading;
					}
					existing.missing = false;
					delete this.data.points[key];
				} else {
					const sep = targetKey.indexOf("::");
					const np = {
						...point,
						file: targetKey.slice(0, sep),
						heading: targetKey.slice(sep + 2),
						previousHeading: point.heading,
						missing: false,
					};
					delete this.data.points[key];
					this.data.points[targetKey] = np;
				}
				await this.persist();
				this.refresh();
				new Notice("已重定向");
			}
		).open();
	}

	async deletePoint(key) {
		const point = this.data.points[key];
		if (!point) return;
		new ConfirmationModal(this.app, `确定删除「${point.heading}」吗？其全部复习进度将被清除。`, async () => {
			delete this.data.points[key];
			await this.persist();
			this.refresh();
			new Notice("已删除");
		}).open();
	}

	exportData() {
		const payload = {
			version: 2,
			exportedAt: dateKey(),
			plugin: this.manifest.id,
			data: this.data,
		};
		const name = `ebbinghaus-export-${dateKey()}.json`;
		const link = document.createElement("a");
		link.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
		link.download = name;
		document.body.appendChild(link);
		link.click();
		link.remove();
		URL.revokeObjectURL(link.href);
		new Notice(`已导出：${name}（${Object.keys(this.data.points).length} 个知识点）`);
	}

	async importData(text) {
		let payload;
		try {
			payload = JSON.parse(text);
		} catch (e) {
			throw new Error("JSON 解析失败：" + (e && e.message ? e.message : String(e)));
		}
		const data = payload && payload.data ? payload.data : payload;
		if (!data || typeof data !== "object") {
			throw new Error("文件内容不是有效的导出数据");
		}
		if (!data.points || typeof data.points !== "object") {
			throw new Error("导出数据中缺少 points 字段");
		}
		if (!data.config || typeof data.config !== "object") {
			throw new Error("导出数据中缺少 config 字段");
		}
		this.data = data;
		if (this.data.version === undefined) this.data.version = 2;
		await this.migrateData();
		await this.persist();
		this.refresh();
		new Notice(`导入成功：${Object.keys(this.data.points).length} 个知识点`);
	}

	async openHeading(key) {
		const point = this.data.points[key];
		if (!point) return;
		const file = this.app.vault.getAbstractFileByPath(point.file);
		if (!(file instanceof TFile)) return;
		await this.app.workspace.openLinkText(point.file, "", true);
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) return;
		const cache = this.app.metadataCache.getFileCache(file);
		const h = cache && cache.headings
			? cache.headings.find((x) => x.level === this.settings.headingLevel && x.heading === point.heading)
			: null;
		const editor = view.editor;
		const line = h ? Math.min(h.position.start.line, editor.lineCount() - 1) : 0;
		editor.setCursor({ line, ch: 0 });
		editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
	}

	// ---------- UI 刷新 ----------

	dueCount() {
		let n = 0;
		for (const p of Object.values(this.data.points)) {
			if (this.isDue(p)) n++;
		}
		return n;
	}

	refresh() {
		const n = this.dueCount();
		try {
			this.statusBarItem.setText(n > 0 ? `待复习 ${n}` : "Ebbinghaus 完成");
		} catch (e) {
			this.statusBarItem.textContent = n > 0 ? `待复习 ${n}` : "Ebbinghaus 完成";
		}
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (leaf && leaf.view instanceof EbbinghausView) {
			leaf.view.render();
		}
	}
}

class EbbinghausView extends ItemView {
	constructor(leaf, plugin) {
		super(leaf);
		this.plugin = plugin;
		this.masteredCollapsed = false;
		this.masteredPage = 0;
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getDisplayText() {
		return "Ebbinghaus 复习";
	}

	getIcon() {
		return "book-marked";
	}

	async onOpen() {
		this.render();
	}

	render() {
		const { contentEl } = this;
		contentEl.empty();
		const plugin = this.plugin;
		const today = moment().startOf("day");
		const entries = Object.entries(plugin.data.points);
		const due = entries.filter(([, p]) => plugin.isDue(p));
		const future = entries.filter(([, p]) => !plugin.isDue(p) && !plugin.isMastered(p));
		const mastered = entries.filter(([, p]) => plugin.isMastered(p));

		const header = contentEl.createDiv({ cls: "ebh-header" });
		const headerMain = header.createDiv({ cls: "ebh-header-main" });
		headerMain.createDiv({ cls: "ebh-title", text: "复习计划" });
		headerMain.createDiv({ cls: "ebh-subtitle", text: "由于 Obsidian 的自动保存机制，自动扫描仅在关闭文件时和退出软件时触发" });
		const btnRow = header.createDiv({ cls: "ebh-header-actions" });
		const scanBtn = btnRow.createEl("button", { cls: "ebh-btn", text: "扫描" });
		this.registerDomEvent(scanBtn, "click", () => plugin.scan(true));
		const settingsBtn = btnRow.createEl("button", { cls: "ebh-btn", text: "设置" });
		this.registerDomEvent(settingsBtn, "click", () => {
			this.app.setting.open();
			this.app.setting.openTabById(plugin.manifest.id);
		});

		const reviewedCount = entries.filter(([, p]) => plugin.reviewCount(p) > 0).length;
		contentEl.createDiv({
			cls: "ebh-summary",
			text: `待复习 ${due.length} · 未到期 ${future.length} · 已复习 ${reviewedCount} · 已掌握 ${mastered.length}`,
		});

		if (due.length) {
			const section = contentEl.createDiv({ cls: "ebh-section" });
			section.createDiv({ cls: "ebh-section-title", text: "今日待复习" });
			const list = section.createDiv({ cls: "ebh-list" });
			due.sort((a, b) => {
				const d = plugin.dueDate(a[1], plugin.currentStage(a[1]))
					.diff(plugin.dueDate(b[1], plugin.currentStage(b[1])));
				return d || a[1].file.localeCompare(b[1].file);
			});
			for (const [key, p] of due) this.buildItem(list, key, p, "due");
		} else {
			contentEl.createDiv({ cls: "ebh-empty", text: "今天没有到期的知识点" });
		}

		if (future.length) {
			const section = contentEl.createDiv({ cls: "ebh-section" });
			section.createDiv({ cls: "ebh-section-title", text: "后续计划" });
			const list = section.createDiv({ cls: "ebh-list" });
			future.sort((a, b) => {
				const d = plugin.dueDate(a[1], plugin.currentStage(a[1]))
					.diff(plugin.dueDate(b[1], plugin.currentStage(b[1])));
				return d || a[1].file.localeCompare(b[1].file);
			});
			for (const [key, p] of future) this.buildItem(list, key, p, "future");
		}

		if (mastered.length) {
			const section = contentEl.createDiv({ cls: "ebh-section" });
			const head = section.createDiv({
				cls: "ebh-section-title ebh-collapsible",
				text: `已掌握（${mastered.length}）`,
			});
			const list = section.createDiv({ cls: "ebh-list" });
			if (this.masteredCollapsed) list.addClass("ebh-hidden");
			this.registerDomEvent(head, "click", () => {
				this.masteredCollapsed = !this.masteredCollapsed;
				list.toggleClass("ebh-hidden", this.masteredCollapsed);
			});
			mastered.sort((a, b) => a[1].file.localeCompare(b[1].file) || a[1].heading.localeCompare(b[1].heading));

			const pageSize = 20;
			const totalPages = Math.max(1, Math.ceil(mastered.length / pageSize));
			if (this.masteredPage >= totalPages) this.masteredPage = totalPages - 1;
			const start = this.masteredPage * pageSize;
			const slice = mastered.slice(start, start + pageSize);
			for (const [key, p] of slice) this.buildItem(list, key, p, "mastered");

			if (totalPages > 1) {
				const nav = section.createDiv({ cls: "ebh-pager" });
				const prevBtn = nav.createEl("button", { cls: "ebh-btn", text: "上一页", attr: { disabled: this.masteredPage === 0 ? "true" : undefined } });
				const nextBtn = nav.createEl("button", { cls: "ebh-btn", text: "下一页", attr: { disabled: this.masteredPage >= totalPages - 1 ? "true" : undefined } });
				nav.createSpan({ cls: "ebh-page-info", text: `${this.masteredPage + 1} / ${totalPages}` });
				this.registerDomEvent(prevBtn, "click", () => {
					if (this.masteredPage > 0) {
						this.masteredPage--;
						this.render();
					}
				});
				this.registerDomEvent(nextBtn, "click", () => {
					if (this.masteredPage < totalPages - 1) {
						this.masteredPage++;
						this.render();
					}
				});
			}
		}
	}

	buildItem(listEl, key, point, kind) {
		const plugin = this.plugin;
		const today = moment().startOf("day");
		const idx = plugin.currentStage(point);
		const item = listEl.createDiv({ cls: `ebh-item ebh-${kind}` });
		if (point.missing) item.addClass("ebh-missing");

		const main = item.createDiv({ cls: "ebh-item-main" });

		const link = main.createEl("a", { cls: "ebh-heading", text: point.heading });
		this.registerDomEvent(link, "click", (e) => {
			e.preventDefault();
			plugin.openHeading(key);
		});

		if (kind === "due" && idx >= 0) {
			main.createSpan({ cls: "ebh-badge ebh-badge-stage", text: `第 ${idx + 1} 次` });
			const due = plugin.dueDate(point, idx);
			if (due.isBefore(today)) {
				main.createSpan({ cls: "ebh-overdue", text: `逾期 ${today.diff(due, "days")} 天` });
			} else {
				main.createSpan({ cls: "ebh-due", text: `到期 ${due.format("MM-DD")}` });
			}
		} else if (kind === "future" && idx >= 0) {
			const due = plugin.dueDate(point, idx);
			main.createSpan({ cls: "ebh-due", text: `下次 ${due.format("MM-DD")} · 第 ${idx + 1} 次` });
		} else if (kind === "mastered") {
			main.createSpan({ cls: "ebh-badge ebh-badge-mastered", text: "已掌握" });
		}
		const rc = plugin.reviewCount(point);
		if (rc > 0 && (kind === "due" || kind === "future")) {
			main.createSpan({ cls: "ebh-badge ebh-badge-review", text: `已复习 ${rc}/${point.stages.length} 次` });
		}
		if (point.missing) {
			main.createSpan({ cls: "ebh-missing-tag", text: "（该标题已不存在）" });
		}

		if (point.previousHeading && point.previousHeading !== point.heading) {
			main.createDiv({
				cls: "ebh-previous-heading",
				text: `原标题：${point.previousHeading}`,
				attr: { title: "重定向前的原始标题" },
			});
		}

		if (point.firstSeen) {
			main.createDiv({ cls: "ebh-firstseen", text: `首次记录 ${point.firstSeen}`, attr: { title: "首次被扫描到的日期" } });
		}

		main.createDiv({ cls: "ebh-file", text: point.file, attr: { title: point.file } });

		const actions = item.createDiv({ cls: "ebh-actions" });
		if (kind === "due") {
			const done = actions.createEl("button", { cls: "ebh-btn ebh-btn-done", text: "完成复习" });
			this.registerDomEvent(done, "click", () => plugin.completeStage(key));
		}
		if (rc > 0) {
			const reset = actions.createEl("button", { cls: "ebh-btn", text: "重新学习" });
			this.registerDomEvent(reset, "click", () => plugin.resetPoint(key));
		}
		if (point.missing) {
			const redirect = actions.createEl("button", { cls: "ebh-btn", text: "重定向" });
			this.registerDomEvent(redirect, "click", () => plugin.redirectPoint(key));
			const del = actions.createEl("button", { cls: "ebh-btn", text: "删除" });
			this.registerDomEvent(del, "click", () => plugin.deletePoint(key));
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

class ListPickerModal extends Modal {
	constructor(app, title, options, onConfirm) {
		super(app);
		this.title = title;
		this.options = options;
		this.onConfirm = onConfirm;
		this.checked = new Set();
	}

	onOpen() {
		const { contentEl } = this;
		try {
			this._buildPicker(contentEl);
		} catch (e) {
			console.error("[Ebbinghaus] picker error:", e);
			contentEl.empty();
			contentEl.createDiv({ cls: "ebh-picker-error", text: "打开选择列表失败：" + (e && e.message ? e.message : String(e)) });
		}
	}

	_buildPicker(contentEl) {
		contentEl.createEl("h3", { text: this.title });
		const filterInput = contentEl.createEl("input", {
			type: "text",
			placeholder: "搜索…",
			cls: "ebh-filter",
		});
		const listEl = contentEl.createDiv({ cls: "ebh-picker-list" });
		const footer = contentEl.createDiv({ cls: "ebh-modal-btns" });

		const applyBtn = footer.createEl("button", { cls: "mod-cta", text: "添加" });
		applyBtn.disabled = true;
		const cancelBtn = footer.createEl("button", { text: "取消" });
		cancelBtn.addEventListener("click", () => this.close());

		const updateBtn = () => {
			applyBtn.disabled = this.checked.size === 0;
			applyBtn.textContent = this.checked.size > 0 ? `添加所选（${this.checked.size}）` : "添加";
		};
		applyBtn.addEventListener("click", async () => {
			await this.onConfirm(Array.from(this.checked));
			this.close();
		});

		const render = () => {
			listEl.empty();
			const q = filterInput.value.trim().toLowerCase();
			const items = this.options.filter((o) => !q || o.display.toLowerCase().includes(q));
			for (const o of items) {
				const row = listEl.createDiv({ cls: "ebh-picker-item" });
				const box = row.createSpan({ cls: "ebh-picker-box", text: this.checked.has(o.path) ? "✓" : "" });
				row.createSpan({ cls: "ebh-picker-label", text: o.display });
				if (this.checked.has(o.path)) row.addClass("ebh-picker-selected");
				row.addEventListener("click", () => {
					if (this.checked.has(o.path)) {
						this.checked.delete(o.path);
						row.removeClass("ebh-picker-selected");
						box.setText("");
					} else {
						this.checked.add(o.path);
						row.addClass("ebh-picker-selected");
						box.setText("✓");
					}
					updateBtn();
				});
			}
			if (!items.length) listEl.createDiv({ cls: "ebh-empty", text: "没有匹配项" });
		};
		filterInput.addEventListener("input", render);
		updateBtn();
		render();
	}

	onClose() {
		this.contentEl.empty();
	}
}

class HeadingPickerModal extends Modal {
	constructor(app, title, options, onConfirm) {
		super(app);
		this.title = title;
		this.options = options;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.createEl("h3", { text: this.title });
		const filterInput = contentEl.createEl("input", {
			type: "text",
			placeholder: "搜索…",
			cls: "ebh-filter",
		});
		const listEl = contentEl.createDiv({ cls: "ebh-picker-list" });
		const footer = contentEl.createDiv({ cls: "ebh-modal-btns" });

		let selected = null;
		const confirmBtn = footer.createEl("button", { cls: "mod-cta", text: "重定向" });
		confirmBtn.disabled = true;
		const cancelBtn = footer.createEl("button", { text: "取消" });
		cancelBtn.addEventListener("click", () => this.close());

		const render = () => {
			listEl.empty();
			const q = filterInput.value.trim().toLowerCase();
			const items = this.options.filter((o) => !q || o.display.toLowerCase().includes(q));
			for (const o of items) {
				const row = listEl.createDiv({ cls: "ebh-picker-item" });
				row.createSpan({ cls: "ebh-picker-label", text: o.display });
				if (selected === o.key) row.addClass("ebh-picker-selected");
				row.addEventListener("click", () => {
					selected = o.key;
					confirmBtn.disabled = false;
					render();
				});
			}
			if (!items.length) listEl.createDiv({ cls: "ebh-empty", text: "没有匹配项" });
		};
		filterInput.addEventListener("input", render);

		confirmBtn.addEventListener("click", async () => {
			if (selected) {
				await this.onConfirm(selected);
				this.close();
			}
		});

		render();
	}

	onClose() {
		this.contentEl.empty();
	}
}

class ConfirmationModal extends Modal {
	constructor(app, message, onConfirm) {
		super(app);
		this.message = message;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.createEl("h3", { text: "确认" });
		contentEl.createDiv({ cls: "ebh-confirm-msg", text: this.message });
		const row = contentEl.createDiv({ cls: "ebh-modal-btns" });
		const ok = row.createEl("button", { cls: "mod-cta", text: "确认" });
		ok.addEventListener("click", async () => {
			await this.onConfirm();
			this.close();
		});
		const cancel = row.createEl("button", { text: "取消" });
		cancel.addEventListener("click", () => this.close());
	}

	onClose() {
		this.contentEl.empty();
	}
}

class ImportModal extends Modal {
	constructor(app, plugin) {
		super(app);
		this.plugin = plugin;
		this.file = null;
		this.text = null;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.createEl("h3", { text: "导入复习记录" });
		contentEl.createDiv({ cls: "ebh-confirm-msg", text: "选择之前导出的 JSON 文件。导入将覆盖当前全部记录。", attr: { style: "margin-bottom: 12px;" } });

		const fileRow = contentEl.createDiv({ cls: "ebh-modal-btns" });
		const fileInput = fileRow.createEl("input", { type: "file", attr: { accept: "application/json,.json" } });
		fileInput.style.flex = "1";
		fileInput.addEventListener("change", async () => {
			const f = fileInput.files && fileInput.files[0];
			if (!f) return;
			this.file = f;
			this.text = await f.text();
			statusEl.setText(`已选择：${f.name}`);
			statusEl.removeClass("ebh-error");
		});

		const statusEl = contentEl.createDiv({ cls: "ebh-confirm-msg", text: "尚未选择文件" });

		const row = contentEl.createDiv({ cls: "ebh-modal-btns" });
		const ok = row.createEl("button", { cls: "mod-cta", text: "导入" });
		ok.addEventListener("click", async () => {
			if (!this.text) {
				statusEl.setText("请先选择 JSON 文件");
				statusEl.addClass("ebh-error");
				return;
			}
			try {
				await this.plugin.importData(this.text);
				this.close();
			} catch (e) {
				statusEl.setText(e.message || String(e));
				statusEl.addClass("ebh-error");
			}
		});
		const cancel = row.createEl("button", { text: "取消" });
		cancel.addEventListener("click", () => this.close());
	}

	onClose() {
		this.contentEl.empty();
	}
}

class EbbinghausSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("扫描与排期").setHeading();

		new Setting(containerEl)
			.setName("目标文件夹")
			.setDesc("递归扫描所选文件夹及其所有子文件夹下的笔记。一个都不选、也不指定文件时，扫描整个仓库。")
			.addButton((btn) =>
				btn.setButtonText("添加文件夹…").onClick(() => {
					const existing = new Set(this.plugin.settings.folders);
					new ListPickerModal(
						this.app,
						"选择目标文件夹",
						this.plugin.vaultFolderList().filter((o) => !existing.has(o.path)),
						async (paths) => {
							this.plugin.settings.folders = Array.from(new Set([...this.plugin.settings.folders, ...paths]));
							await this.plugin.persist();
							this.plugin.scan(false);
							this.renderChips();
						}
					).open();
				})
			);

		this.folderChips = containerEl.createDiv({ cls: "ebh-chips" });

		new Setting(containerEl)
			.setName("指定文件")
			.setDesc("额外扫描指定的单个文件（即使不在所选文件夹内）。")
			.addButton((btn) =>
				btn.setButtonText("添加文件…").onClick(() => {
					const existing = new Set(this.plugin.settings.files);
					new ListPickerModal(
						this.app,
						"选择要扫描的文件",
						this.plugin.vaultMarkdownFiles().filter((o) => !existing.has(o.path)),
						async (paths) => {
							this.plugin.settings.files = Array.from(new Set([...this.plugin.settings.files, ...paths]));
							await this.plugin.persist();
							this.plugin.scan(false);
							this.renderChips();
						}
					).open();
				})
			);

		this.fileChips = containerEl.createDiv({ cls: "ebh-chips" });

		new Setting(containerEl)
			.setName("标题级别")
			.setDesc("作为知识点提取的标题级别")
			.addDropdown((dropdown) => {
				for (let i = 1; i <= 6; i++) dropdown.addOption(String(i), `H${i}`);
				dropdown.setValue(String(this.plugin.settings.headingLevel));
				dropdown.onChange(async (value) => {
					this.plugin.settings.headingLevel = Number(value);
					await this.plugin.persist();
					this.plugin.scan(false);
				});
			});

		new Setting(containerEl)
			.setName("复习间隔（天）")
			.setDesc("学习当天记为第 0 天，之后分别在第几天提醒复习。逗号分隔。")
			.addText((text) => {
				text.setValue(this.plugin.settings.intervals.join(","));
				text.onChange(async (value) => {
					const arr = value
						.split(",")
						.map((s) => parseInt(s.trim(), 10))
						.filter((n) => Number.isInteger(n) && n > 0);
					if (arr.length) {
						this.plugin.settings.intervals = arr;
						await this.plugin.persist();
					}
				});
			});

		new Setting(containerEl)
			.setName("启动时提醒")
			.setDesc("插件加载时若有到期的知识点，弹出通知")
			.addToggle((toggle) => {
				toggle.setValue(this.plugin.settings.notifyOnLoad);
				toggle.onChange(async (value) => {
					this.plugin.settings.notifyOnLoad = value;
					await this.plugin.persist();
				});
			});

		new Setting(containerEl).setName("工具").setHeading();

		new Setting(containerEl)
			.setName("立即扫描")
			.setDesc("重新扫描所选文件夹，把新出现的标题加入复习计划")
			.addButton((btn) =>
				btn.setButtonText("扫描").onClick(async () => {
					await this.plugin.scan(true);
				})
			);

		new Setting(containerEl)
			.setName("清空记录")
			.setDesc("删除所有已记录的知识点与进度，然后重新扫描")
			.addButton((btn) =>
				btn.setWarning().setButtonText("清空").onClick(() => {
					new ConfirmationModal(this.app, "确定清空所有复习记录？此操作不可恢复。", async () => {
						this.plugin.data.points = {};
						await this.plugin.persist();
						await this.plugin.scan(false);
					}).open();
				})
			);

		new Setting(containerEl)
			.setName("导出数据")
			.setDesc("把全部复习记录导出为 JSON 文件，便于备份或迁移")
			.addButton((btn) =>
				btn.setButtonText("导出").onClick(() => this.plugin.exportData())
			);

		new Setting(containerEl)
			.setName("导入数据")
			.setDesc("从导出的 JSON 文件恢复复习记录（覆盖当前数据）")
			.addButton((btn) =>
				btn.setButtonText("导入").onClick(() => new ImportModal(this.app, this.plugin).open())
			);

		this.renderChips();
	}

	renderChips() {
		if (!this.folderChips || !this.fileChips) return;
		this.folderChips.empty();
		this.fileChips.empty();
		if (!this.plugin.settings.folders.length && !this.plugin.settings.files.length) {
			this.folderChips.createDiv({ cls: "ebh-chips-empty", text: "当前范围：整个仓库" });
		}
		for (const path of this.plugin.settings.folders) {
			this.buildChip(this.folderChips, path, async () => {
				this.plugin.settings.folders = this.plugin.settings.folders.filter((p) => p !== path);
				await this.plugin.persist();
				this.plugin.scan(false);
				this.renderChips();
			});
		}
		for (const path of this.plugin.settings.files) {
			this.buildChip(this.fileChips, path, async () => {
				this.plugin.settings.files = this.plugin.settings.files.filter((p) => p !== path);
				await this.plugin.persist();
				this.plugin.scan(false);
				this.renderChips();
			});
		}
	}

	buildChip(container, label, onRemove) {
		const chip = container.createDiv({ cls: "ebh-chip" });
		chip.createSpan({ cls: "ebh-chip-label", text: label, attr: { title: label } });
		const remove = chip.createSpan({ cls: "ebh-chip-remove", text: "×" });
		remove.addEventListener("click", onRemove);
	}
}

module.exports = EbbinghausPlugin;
