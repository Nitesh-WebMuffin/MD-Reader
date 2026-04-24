import { parseMarkdownDocument } from "./markdown.js";
import { pickPreferredVoice, SpeechReader } from "./reader.js";
import {
  clamp,
  compareText,
  countWords,
  createId,
  estimateDurationMsFromWords,
  formatDuration,
  getSystemTheme,
  stripExtension,
} from "./utils.js";

const STORAGE_KEYS = {
  theme: "md-reader-theme",
  voice: "md-reader-voice",
  rate: "md-reader-rate",
};

const DEFAULT_RATE = 1;
const MIN_RATE = 0.6;
const MAX_RATE = 2.4;
const SELECTED_FILES_GROUP = "Selected Files";
const SKIP_AHEAD_MS = 10_000;
const READER_SAFE_TOP_RATIO = 0.14;
const READER_SAFE_BOTTOM_RATIO = 0.82;
const READER_ANCHOR_RATIO = 0.3;

const elements = {
  addFilesButton: document.querySelector("#add-files-btn"),
  addFolderButton: document.querySelector("#add-folder-btn"),
  appShell: document.querySelector(".app-shell"),
  clearLibraryButton: document.querySelector("#clear-library-btn"),
  closeLibraryDrawerButton: document.querySelector("#close-library-drawer-btn"),
  closeSectionDrawerButton: document.querySelector("#close-section-drawer-btn"),
  drawerBackdrop: document.querySelector("#drawer-backdrop"),
  drawerEmptyState: document.querySelector("#drawer-empty-state"),
  downloadCombinedButton: document.querySelector("#download-combined-btn"),
  emptyState: document.querySelector("#empty-state"),
  fileInput: document.querySelector("#file-input"),
  fileTime: document.querySelector("#file-time"),
  folderInput: document.querySelector("#folder-input"),
  libraryDrawer: document.querySelector("#library-drawer"),
  libraryDrawerButton: document.querySelector("#library-drawer-btn"),
  libraryNav: document.querySelector("#library-nav"),
  libraryStatus: document.querySelector("#library-status"),
  nextButton: document.querySelector("#next-btn"),
  nextSectionButton: document.querySelector("#next-section-btn"),
  playToggleButton: document.querySelector("#play-toggle-btn"),
  prevButton: document.querySelector("#prev-btn"),
  rateRange: document.querySelector("#rate-range"),
  rateValue: document.querySelector("#rate-value"),
  readerContextDetail: document.querySelector("#reader-context-detail"),
  readerContextTitle: document.querySelector("#reader-context-title"),
  readerContent: document.querySelector("#reader-content"),
  readerScroll: document.querySelector("#reader-scroll"),
  readerShell: document.querySelector(".reader-shell"),
  remainingTime: document.querySelector("#remaining-time"),
  sectionDrawer: document.querySelector("#section-drawer"),
  sectionNav: document.querySelector("#section-nav"),
  sectionsDrawerButton: document.querySelector("#sections-drawer-btn"),
  setupPanel: document.querySelector("#setup-panel"),
  setupToggleButton: document.querySelector("#setup-toggle-btn"),
  skipButton: document.querySelector("#skip-btn"),
  stopButton: document.querySelector("#stop-btn"),
  themeToggleButton: document.querySelector("#theme-toggle-btn"),
  totalTime: document.querySelector("#total-time"),
  transportBar: document.querySelector("#transport-bar"),
  transportPosition: document.querySelector("#transport-position"),
  transportPositionDetail: document.querySelector("#transport-position-detail"),
  transportRate: document.querySelector("#transport-rate"),
  transportStatus: document.querySelector("#transport-status"),
  transportVoice: document.querySelector("#transport-voice"),
  traySummary: document.querySelector("#tray-summary"),
  voiceSelect: document.querySelector("#voice-select"),
  voiceStatus: document.querySelector("#voice-status"),
};

const state = {
  activeDrawer: "none",
  currentQueueIndex: 0,
  documentByFileId: new Map(),
  firstQueueIndexByFileId: new Map(),
  groupedFiles: [],
  importedFiles: [],
  isAutoCollapsedByLoad: false,
  isLibraryLoaded: false,
  isSetupCollapsed: false,
  lastImportReport: null,
  playbackStatus: "idle",
  queue: [],
  queueIndexBySectionId: new Map(),
  rate: clamp(
    Number.parseFloat(localStorage.getItem(STORAGE_KEYS.rate)) || DEFAULT_RATE,
    MIN_RATE,
    MAX_RATE,
  ),
  readerMetrics: {
    anchorOffset: 0,
    controlsHeight: 0,
    safeBottom: 0,
    safeTop: 0,
    viewportHeight: 0,
  },
  renderedDocuments: [],
  sectionById: new Map(),
  sections: [],
  selectedVoiceURI: localStorage.getItem(STORAGE_KEYS.voice) || "",
  theme: localStorage.getItem(STORAGE_KEYS.theme) || getSystemTheme(),
  voices: [],
};

const reader = new SpeechReader({
  onBlockStart(index) {
    state.currentQueueIndex = index;
    syncReaderFocus({ scrollMode: "smooth" });
    renderTimeSummary();
  },
  onQueueEnd(lastIndex) {
    if (Number.isInteger(lastIndex) && lastIndex >= 0) {
      state.currentQueueIndex = lastIndex;
      syncReaderFocus({ scrollMode: "none" });
    }

    renderTimeSummary();
  },
  onStatusChange(status) {
    state.playbackStatus = status;
    renderReaderContext();
    renderTransportState();
    renderTraySummary();
  },
});

let metricsFrame = 0;
let resizeObserver = null;

initialize();

function initialize() {
  applyTheme();
  updateThemeButton();
  updateRateUI();
  reader.setRate(state.rate);
  bindEvents();
  renderNavigation();
  renderLibraryStatus();
  renderVoiceSelect();
  renderVoiceStatus();
  renderReaderContext();
  renderTimeSummary();
  renderTransportState();
  renderAppShell();
  renderDrawerState();
  refreshVoices();
  scheduleReaderMetricsUpdate();
  setupResizeObserver();

  if (reader.isSupported()) {
    window.speechSynthesis.onvoiceschanged = () => {
      refreshVoices();
    };

    window.setTimeout(() => {
      refreshVoices();
    }, 150);
  } else {
    elements.voiceSelect.disabled = true;
    elements.voiceStatus.textContent =
      "Speech synthesis is not supported in this browser.";
    renderTransportState();
  }
}

function bindEvents() {
  elements.addFilesButton.addEventListener("click", () => {
    elements.fileInput.click();
  });

  elements.addFolderButton.addEventListener("click", () => {
    elements.folderInput.click();
  });

  elements.clearLibraryButton.addEventListener("click", () => {
    clearLibrary();
  });

  elements.downloadCombinedButton.addEventListener("click", () => {
    downloadCombinedMarkdown();
  });

  elements.fileInput.addEventListener("change", async (event) => {
    await importSelection(event.target.files, "files");
    event.target.value = "";
  });

  elements.folderInput.addEventListener("change", async (event) => {
    await importSelection(event.target.files, "folder");
    event.target.value = "";
  });

  elements.setupToggleButton.addEventListener("click", () => {
    if (!state.isLibraryLoaded) {
      return;
    }

    state.isSetupCollapsed = !state.isSetupCollapsed;
    renderAppShell();
  });

  elements.themeToggleButton.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    localStorage.setItem(STORAGE_KEYS.theme, state.theme);
    applyTheme();
    updateThemeButton();
  });

  elements.voiceSelect.addEventListener("change", () => {
    state.selectedVoiceURI = elements.voiceSelect.value;
    localStorage.setItem(STORAGE_KEYS.voice, state.selectedVoiceURI);
    syncSelectedVoice();
    renderVoiceStatus();
    renderTransportState();
  });

  elements.rateRange.addEventListener("input", () => {
    state.rate = clamp(
      Number.parseFloat(elements.rateRange.value) || DEFAULT_RATE,
      MIN_RATE,
      MAX_RATE,
    );
    localStorage.setItem(STORAGE_KEYS.rate, String(state.rate));
    reader.setRate(state.rate);
    recalculateQueueEstimates();
    updateRateUI();
    renderTimeSummary();
    renderTransportState();
    renderReaderContext();
  });

  elements.playToggleButton.addEventListener("click", () => {
    togglePlayback();
  });

  elements.stopButton.addEventListener("click", () => {
    stopAndReset();
  });

  elements.prevButton.addEventListener("click", () => {
    shiftQueuePosition(-1);
  });

  elements.nextButton.addEventListener("click", () => {
    shiftQueuePosition(1);
  });

  elements.nextSectionButton.addEventListener("click", () => {
    jumpToNextSection();
  });

  elements.skipButton.addEventListener("click", () => {
    skipAhead();
  });

  elements.libraryDrawerButton.addEventListener("click", () => {
    toggleDrawer("library");
  });

  elements.sectionsDrawerButton.addEventListener("click", () => {
    toggleDrawer("sections");
  });

  elements.closeLibraryDrawerButton.addEventListener("click", () => {
    setActiveDrawer("none");
  });

  elements.closeSectionDrawerButton.addEventListener("click", () => {
    setActiveDrawer("none");
  });

  elements.drawerBackdrop.addEventListener("click", () => {
    setActiveDrawer("none");
  });

  elements.readerContent.addEventListener("click", (event) => {
    if (event.target.closest("a")) {
      return;
    }

    const targetBlock = event.target.closest(".md-block");

    if (!targetBlock) {
      return;
    }

    const queueIndex = Number.parseInt(targetBlock.dataset.queueIndex ?? "-1", 10);

    if (Number.isInteger(queueIndex) && queueIndex >= 0) {
      focusQueueIndex(queueIndex, { scrollMode: "auto" });
    }
  });

  elements.libraryNav.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-file-id]");

    if (!trigger) {
      return;
    }

    const queueIndex = state.firstQueueIndexByFileId.get(trigger.dataset.fileId);

    if (Number.isInteger(queueIndex)) {
      focusQueueIndex(queueIndex, { scrollMode: "auto" });
    }
  });

  elements.sectionNav.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-section-id]");

    if (!trigger) {
      return;
    }

    const queueIndex = state.queueIndexBySectionId.get(trigger.dataset.sectionId);

    if (Number.isInteger(queueIndex)) {
      focusQueueIndex(queueIndex, { scrollMode: "auto" });
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.activeDrawer !== "none") {
      setActiveDrawer("none");
    }
  });

  window.addEventListener("resize", () => {
    scheduleReaderMetricsUpdate();
  });
}

function setupResizeObserver() {
  if (!("ResizeObserver" in window)) {
    return;
  }

  resizeObserver = new ResizeObserver(() => {
    scheduleReaderMetricsUpdate();
  });

  resizeObserver.observe(elements.readerShell);
  resizeObserver.observe(elements.transportBar);
  resizeObserver.observe(elements.readerScroll);
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
}

function updateThemeButton() {
  const isDark = state.theme === "dark";
  elements.themeToggleButton.textContent = isDark ? "Light Mode" : "Dark Mode";
  elements.themeToggleButton.setAttribute("aria-pressed", String(isDark));
}

function updateRateUI() {
  const rateText = `${state.rate.toFixed(1)}x`;
  elements.rateRange.value = String(state.rate);
  elements.rateValue.value = rateText;
  elements.transportRate.textContent = rateText;
}

function toggleDrawer(drawerName) {
  if (drawerName === "library" && !state.isLibraryLoaded) {
    return;
  }

  if (drawerName === "sections" && !state.sections.length) {
    return;
  }

  setActiveDrawer(state.activeDrawer === drawerName ? "none" : drawerName);
}

function setActiveDrawer(drawerName) {
  const nextDrawer =
    drawerName === "library" || drawerName === "sections" ? drawerName : "none";

  if (nextDrawer === "library" && !state.isLibraryLoaded) {
    state.activeDrawer = "none";
  } else if (nextDrawer === "sections" && !state.sections.length) {
    state.activeDrawer = "none";
  } else {
    state.activeDrawer = nextDrawer;
  }

  renderDrawerState();
}

function renderDrawerState() {
  const isLibraryOpen = state.activeDrawer === "library";
  const isSectionsOpen = state.activeDrawer === "sections";
  const showEmptyState = !isLibraryOpen && !isSectionsOpen;

  elements.appShell.dataset.drawer = state.activeDrawer;
  elements.drawerBackdrop.hidden = true;
  elements.libraryDrawer.hidden = !isLibraryOpen;
  elements.sectionDrawer.hidden = !isSectionsOpen;
  elements.drawerEmptyState.hidden = !showEmptyState;
  elements.libraryDrawerButton.classList.toggle("is-active", isLibraryOpen);
  elements.sectionsDrawerButton.classList.toggle("is-active", isSectionsOpen);
  elements.libraryDrawerButton.setAttribute("aria-expanded", String(isLibraryOpen));
  elements.sectionsDrawerButton.setAttribute("aria-expanded", String(isSectionsOpen));

  if (showEmptyState) {
    elements.drawerEmptyState.querySelector("p").textContent = state.isLibraryLoaded
      ? "Open Library or Sections to browse the current reading queue."
      : "Import files to browse the current reading queue.";
  }

  if (isLibraryOpen) {
    const activeButton = elements.libraryNav.querySelector(".nav-button.is-active");
    activeButton?.scrollIntoView({ block: "nearest" });
  }

  if (isSectionsOpen) {
    const activeButton = elements.sectionNav.querySelector(".nav-button.is-active");
    activeButton?.scrollIntoView({ block: "nearest" });
  }
}

function renderAppShell() {
  elements.appShell.dataset.setupCollapsed = String(state.isSetupCollapsed);
  elements.appShell.dataset.libraryLoaded = String(state.isLibraryLoaded);
  elements.setupToggleButton.hidden = !state.isLibraryLoaded;
  elements.setupToggleButton.textContent = state.isSetupCollapsed
    ? "Manage Library"
    : "Hide Setup";
  elements.setupToggleButton.setAttribute(
    "aria-expanded",
    String(!state.isSetupCollapsed),
  );
  elements.setupPanel.setAttribute("aria-hidden", String(state.isSetupCollapsed));
  if ("inert" in elements.setupPanel) {
    elements.setupPanel.inert = state.isSetupCollapsed;
  }
  elements.clearLibraryButton.disabled = !state.isLibraryLoaded;
  elements.downloadCombinedButton.disabled = !state.importedFiles.length;
  elements.libraryDrawerButton.disabled = !state.isLibraryLoaded;
  elements.sectionsDrawerButton.disabled = !state.sections.length;
  elements.emptyState.hidden = state.importedFiles.length > 0;
  renderTraySummary();
  scheduleReaderMetricsUpdate();
}

function renderTraySummary() {
  if (!state.importedFiles.length) {
    elements.traySummary.textContent =
      "Load markdown files or folders to create a focused reading view.";
    return;
  }

  if (!state.queue.length) {
    elements.traySummary.textContent = elements.libraryStatus.textContent;
    return;
  }

  const currentDocument = getCurrentDocumentRecord();
  const statusLabel = formatPlaybackStatus(state.playbackStatus);
  const positionLabel = `${state.currentQueueIndex + 1}/${state.queue.length}`;

  elements.traySummary.textContent = `${statusLabel} • ${
    currentDocument?.title ?? "Reading queue"
  } • ${positionLabel}`;
}

async function importSelection(fileList, mode) {
  const files = Array.from(fileList ?? []);

  if (!files.length) {
    return;
  }

  const markdownFiles = files.filter(isMarkdownFile);
  const ignoredCount = files.length - markdownFiles.length;

  if (!markdownFiles.length) {
    state.lastImportReport = {
      ignored: ignoredCount,
      imported: 0,
      mode,
    };
    renderLibraryStatus();
    renderAppShell();
    return;
  }

  const importedRecords = await Promise.all(
    markdownFiles.map((file) => createImportedFileRecord(file, mode)),
  );

  const hadLoadedLibrary = state.isLibraryLoaded;

  state.importedFiles = [...state.importedFiles, ...importedRecords];
  state.lastImportReport = {
    ignored: ignoredCount,
    imported: importedRecords.length,
    mode,
  };

  if (importedRecords.length && !hadLoadedLibrary && !state.isAutoCollapsedByLoad) {
    state.isSetupCollapsed = true;
    state.isAutoCollapsedByLoad = true;
  }

  rebuildLibrary();
}

function isMarkdownFile(file) {
  return /\.(md|markdown)$/i.test(file.name);
}

async function createImportedFileRecord(file, mode) {
  const rawMarkdown = await file.text();
  const relativePath =
    mode === "folder" && file.webkitRelativePath
      ? file.webkitRelativePath.replace(/\\/g, "/")
      : file.name;
  const pathSegments = relativePath.split("/");
  const fileName = pathSegments[pathSegments.length - 1] || file.name;
  const folderPath =
    mode === "folder" ? pathSegments.slice(0, -1).join("/") || pathSegments[0] : "";

  return {
    id: createId("file"),
    rootLabel: mode === "folder" ? pathSegments[0] ?? fileName : SELECTED_FILES_GROUP,
    folderPath,
    fileName,
    rawMarkdown,
    relativePath,
  };
}

function clearLibrary() {
  reader.stop();
  state.activeDrawer = "none";
  state.currentQueueIndex = 0;
  state.documentByFileId = new Map();
  state.firstQueueIndexByFileId = new Map();
  state.groupedFiles = [];
  state.importedFiles = [];
  state.isAutoCollapsedByLoad = false;
  state.isLibraryLoaded = false;
  state.isSetupCollapsed = false;
  state.lastImportReport = null;
  state.queue = [];
  state.queueIndexBySectionId = new Map();
  state.renderedDocuments = [];
  state.sectionById = new Map();
  state.sections = [];
  elements.readerContent.replaceChildren();
  renderNavigation();
  renderLibraryStatus();
  renderReaderContext();
  renderTimeSummary();
  renderTransportState();
  renderAppShell();
  renderDrawerState();
  syncReaderFocus({ scrollMode: "none" });
}

function rebuildLibrary() {
  reader.stop();
  state.currentQueueIndex = 0;
  state.documentByFileId = new Map();
  state.firstQueueIndexByFileId = new Map();
  state.groupedFiles = [];
  state.renderedDocuments = [];
  state.sectionById = new Map();
  state.sections = [];
  state.queue = [];
  state.queueIndexBySectionId = new Map();
  elements.readerContent.replaceChildren();

  if (!state.importedFiles.length) {
    state.activeDrawer = "none";
    state.isLibraryLoaded = false;
    renderNavigation();
    renderLibraryStatus();
    renderReaderContext();
    renderTimeSummary();
    renderTransportState();
    renderAppShell();
    renderDrawerState();
    syncReaderFocus({ scrollMode: "none" });
    return;
  }

  const sortedFiles = getSortedImportedFiles();

  const groups = buildGroups(sortedFiles);
  const queue = [];
  const sections = [];
  const renderedDocuments = [];
  const documentByFileId = new Map();
  const firstQueueIndexByFileId = new Map();
  const queueIndexBySectionId = new Map();
  const fragment = document.createDocumentFragment();

  for (const group of groups) {
    const groupSection = document.createElement("section");
    groupSection.className = "folder-group";

    const heading = document.createElement("h2");
    heading.className = "group-heading";
    heading.textContent = group.label;
    groupSection.appendChild(heading);

    const groupFiles = [];

    for (const file of group.files) {
      const renderResult = buildFileArticle(file, group.label, {
        firstQueueIndexByFileId,
        queue,
        queueIndexBySectionId,
        sections,
      });

      groupSection.appendChild(renderResult.element);
      renderedDocuments.push(renderResult.documentRecord);
      documentByFileId.set(file.id, renderResult.documentRecord);
      groupFiles.push({
        id: file.id,
        firstQueueIndex: renderResult.firstQueueIndex,
        relativePath: file.relativePath,
        title: renderResult.documentRecord.title,
      });
    }

    fragment.appendChild(groupSection);
    state.groupedFiles.push({
      files: groupFiles,
      key: group.key,
      label: group.label,
    });
  }

  elements.readerContent.replaceChildren(fragment);
  state.documentByFileId = documentByFileId;
  state.isLibraryLoaded = true;
  state.renderedDocuments = renderedDocuments;
  state.sections = sections;
  state.sectionById = new Map(sections.map((section) => [section.id, section]));
  state.queue = queue;
  state.firstQueueIndexByFileId = firstQueueIndexByFileId;
  state.queueIndexBySectionId = queueIndexBySectionId;
  state.activeDrawer =
    state.activeDrawer === "sections" && state.sections.length ? "sections" : "library";

  recalculateQueueEstimates();
  reader.setQueue(state.queue);
  syncSelectedVoice();
  renderNavigation();
  renderLibraryStatus();
  renderReaderContext();
  renderTimeSummary();
  renderTransportState();
  renderAppShell();
  renderDrawerState();
  syncReaderFocus({ scrollMode: "none" });
}

function buildGroups(sortedFiles) {
  const groups = [];
  let currentGroup = null;

  for (const file of sortedFiles) {
    const key = file.folderPath || SELECTED_FILES_GROUP;

    if (!currentGroup || currentGroup.key !== key) {
      currentGroup = {
        files: [],
        key,
        label: key,
      };
      groups.push(currentGroup);
    }

    currentGroup.files.push(file);
  }

  return groups;
}

function getSortedImportedFiles() {
  return [...state.importedFiles].sort((left, right) => {
    const leftGroup = left.folderPath || SELECTED_FILES_GROUP;
    const rightGroup = right.folderPath || SELECTED_FILES_GROUP;

    if (leftGroup === SELECTED_FILES_GROUP && rightGroup !== SELECTED_FILES_GROUP) {
      return -1;
    }

    if (leftGroup !== SELECTED_FILES_GROUP && rightGroup === SELECTED_FILES_GROUP) {
      return 1;
    }

    return (
      compareText(leftGroup, rightGroup) ||
      compareText(left.fileName, right.fileName) ||
      compareText(left.relativePath, right.relativePath)
    );
  });
}

function downloadCombinedMarkdown() {
  if (!state.importedFiles.length) {
    return;
  }

  const combinedMarkdown = buildCombinedMarkdown();
  const blob = new Blob([combinedMarkdown], {
    type: "text/markdown;charset=utf-8",
  });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = objectUrl;
  anchor.download = `combined-markdown-reader-${formatDateStamp(new Date())}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 0);
}

function buildCombinedMarkdown() {
  const groups = buildGroups(getSortedImportedFiles());
  const output = [
    "# Combined Markdown Reader Export",
    "",
    `Exported: ${new Date().toLocaleString()}`,
    `Files: ${state.importedFiles.length}`,
    "",
  ];

  for (const group of groups) {
    output.push(`## ${group.label}`, "");

    for (const file of group.files) {
      const body = stripYamlFrontmatter(file.rawMarkdown).trim();

      output.push(`### ${stripExtension(file.fileName) || file.fileName}`, "");
      output.push(`_Source: ${file.relativePath}_`, "");
      output.push(body || "_No markdown content found in this file._", "");
      output.push("---", "");
    }
  }

  return `${output.join("\n").replace(/\n{4,}/g, "\n\n\n").trim()}\n`;
}

function stripYamlFrontmatter(markdown) {
  const normalized = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  if (lines[0]?.trim() !== "---") {
    return normalized;
  }

  for (let index = 1; index < lines.length; index += 1) {
    const candidate = lines[index].trim();

    if (candidate === "---" || candidate === "...") {
      return lines.slice(index + 1).join("\n").replace(/^\n+/, "");
    }
  }

  return normalized;
}

function formatDateStamp(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");

  return `${year}-${month}-${day}-${hours}${minutes}`;
}

function buildFileArticle(file, groupLabel, collectors) {
  const { queue, sections, firstQueueIndexByFileId, queueIndexBySectionId } = collectors;
  const article = document.createElement("article");
  const header = document.createElement("header");
  const eyebrow = document.createElement("p");
  const title = document.createElement("h3");
  const path = document.createElement("p");
  const content = document.createElement("div");
  const parsedDocument = parseMarkdownDocument(file.rawMarkdown);
  const fallbackTitle = stripExtension(file.fileName) || file.fileName;
  const visibleTitle = fallbackTitle;
  const documentSections = [];
  const blocks = [];
  let currentSectionId = null;

  article.className = "file-section";
  article.dataset.fileId = file.id;
  header.className = "file-header";
  eyebrow.className = "eyebrow";
  eyebrow.textContent =
    groupLabel === SELECTED_FILES_GROUP ? "Selected Files" : file.folderPath || file.rootLabel;
  title.className = "file-title";
  title.textContent = visibleTitle;
  path.className = "file-path";
  path.textContent =
    parsedDocument.title && parsedDocument.title !== fallbackTitle
      ? `${file.relativePath} • First heading: ${parsedDocument.title}`
      : file.relativePath;
  content.className = "md-document";

  header.append(eyebrow, title, path);
  article.append(header, content);

  const appendReadableBlock = (tagName, node, container = content) => {
    const blockId = createId("block");

    if (node.type === "heading") {
      currentSectionId = createId("section");
    }

    const element = document.createElement(tagName);
    element.className = `md-block md-block-${node.type}`;
    element.dataset.blockId = blockId;
    element.dataset.fileId = file.id;

    if (currentSectionId) {
      element.dataset.sectionId = currentSectionId;
    }

    element.innerHTML = node.html;
    container.appendChild(element);

    let queueIndex = null;
    let estimatedMs = 0;
    let wordCount = 0;

    if (node.text) {
      queueIndex = queue.length;
      wordCount = Math.max(1, countWords(node.text));
      estimatedMs = estimateDurationMsFromWords(wordCount, state.rate);

      queue.push({
        blockId,
        estimatedMs,
        fileId: file.id,
        queueIndex,
        sectionId: currentSectionId,
        text: node.text,
        wordCount,
      });

      element.dataset.queueIndex = String(queueIndex);

      if (!firstQueueIndexByFileId.has(file.id)) {
        firstQueueIndexByFileId.set(file.id, queueIndex);
      }
    }

    if (node.type === "heading" && currentSectionId) {
      const sectionRecord = {
        blockId,
        fileId: file.id,
        id: currentSectionId,
        level: node.level ?? 1,
        title: node.text || fallbackTitle,
      };

      documentSections.push(sectionRecord);
      sections.push(sectionRecord);

      if (Number.isInteger(queueIndex)) {
        queueIndexBySectionId.set(currentSectionId, queueIndex);
      }
    }

    blocks.push({
      estimatedMs,
      fileId: file.id,
      id: blockId,
      queueIndex,
      sectionId: currentSectionId,
      text: node.text ?? "",
      type: node.type,
    });
  };

  for (const node of parsedDocument.nodes) {
    if (node.type === "rule") {
      content.appendChild(document.createElement("hr"));
      continue;
    }

    if (node.type === "list") {
      const list = document.createElement(node.ordered ? "ol" : "ul");

      for (const item of node.items) {
        appendReadableBlock("li", { ...item, type: "list-item" }, list);
      }

      content.appendChild(list);
      continue;
    }

    if (node.type === "heading") {
      appendReadableBlock(`h${Math.min(node.level ?? 1, 6)}`, node);
      continue;
    }

    if (node.type === "quote") {
      appendReadableBlock("blockquote", node);
      continue;
    }

    if (node.type === "code") {
      appendReadableBlock("pre", node);
      continue;
    }

    appendReadableBlock("p", node);
  }

  if (!content.childNodes.length) {
    const emptyMessage = document.createElement("p");
    emptyMessage.className = "empty-file";
    emptyMessage.textContent = "No readable markdown blocks found in this file.";
    content.appendChild(emptyMessage);
  }

  return {
    documentRecord: {
      blocks,
      fileId: file.id,
      groupKey: groupLabel,
      html: content.innerHTML,
      sections: documentSections,
      title: visibleTitle,
    },
    element: article,
    firstQueueIndex: firstQueueIndexByFileId.get(file.id) ?? null,
  };
}

function recalculateQueueEstimates() {
  for (const item of state.queue) {
    item.estimatedMs = estimateDurationMsFromWords(item.wordCount, state.rate);
  }

  for (const documentRecord of state.renderedDocuments) {
    for (const block of documentRecord.blocks) {
      if (Number.isInteger(block.queueIndex)) {
        block.estimatedMs = state.queue[block.queueIndex]?.estimatedMs ?? 0;
      }
    }
  }
}

function renderNavigation() {
  renderLibraryNavigation();
  renderSectionNavigation();
}

function renderLibraryNavigation() {
  elements.libraryNav.innerHTML = "";

  if (!state.groupedFiles.length) {
    const emptyMessage = document.createElement("p");
    emptyMessage.className = "nav-placeholder";
    emptyMessage.textContent = "Your imported markdown files will appear here.";
    elements.libraryNav.appendChild(emptyMessage);
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const group of state.groupedFiles) {
    const groupCard = document.createElement("section");
    const groupTitle = document.createElement("h3");
    const groupLabel = document.createElement("span");
    const groupCount = document.createElement("small");

    groupCard.className = "nav-group";
    groupTitle.className = "nav-group-title";
    groupLabel.textContent = group.label;
    groupCount.textContent = `${group.files.length} file${group.files.length === 1 ? "" : "s"}`;
    groupTitle.append(groupLabel, groupCount);
    groupCard.appendChild(groupTitle);

    for (const file of group.files) {
      const button = document.createElement("button");
      const label = document.createElement("span");
      const meta = document.createElement("span");

      button.type = "button";
      button.className = "nav-button";
      button.dataset.fileId = file.id;
      label.className = "nav-label";
      label.textContent = file.title;
      meta.className = "nav-meta";
      meta.textContent = file.relativePath;
      button.append(label, meta);
      groupCard.appendChild(button);
    }

    fragment.appendChild(groupCard);
  }

  elements.libraryNav.appendChild(fragment);
}

function renderSectionNavigation() {
  elements.sectionNav.innerHTML = "";

  if (!state.sections.length) {
    const emptyMessage = document.createElement("p");
    emptyMessage.className = "nav-placeholder";
    emptyMessage.textContent = "Markdown headings will appear here as jump targets.";
    elements.sectionNav.appendChild(emptyMessage);
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const section of state.sections) {
    const button = document.createElement("button");
    const label = document.createElement("span");
    const meta = document.createElement("span");
    const ownerTitle =
      state.documentByFileId.get(section.fileId)?.title ?? "Document";

    button.type = "button";
    button.className = "nav-button section-button";
    button.style.setProperty("--section-level", String(section.level || 1));
    button.dataset.sectionId = section.id;
    label.className = "nav-label";
    label.textContent = section.title;
    meta.className = "nav-meta";
    meta.textContent = ownerTitle;
    button.append(label, meta);
    fragment.appendChild(button);
  }

  elements.sectionNav.appendChild(fragment);
}

function renderLibraryStatus() {
  if (!state.importedFiles.length) {
    elements.libraryStatus.textContent = "Add markdown files or a folder to begin.";
    renderTraySummary();
    return;
  }

  const groupCount = state.groupedFiles.length;
  const summary = `${state.importedFiles.length} markdown file${
    state.importedFiles.length === 1 ? "" : "s"
  } across ${groupCount} group${groupCount === 1 ? "" : "s"}.`;

  if (!state.lastImportReport) {
    elements.libraryStatus.textContent = summary;
    renderTraySummary();
    return;
  }

  const { imported, ignored, mode } = state.lastImportReport;
  const selectionLabel = mode === "folder" ? "folder import" : "file import";

  if (!imported) {
    elements.libraryStatus.textContent = `${summary} Last ${selectionLabel}: no markdown files found${
      ignored ? `, ${ignored} file${ignored === 1 ? "" : "s"} ignored.` : "."
    }`;
    renderTraySummary();
    return;
  }

  elements.libraryStatus.textContent = `${summary} Last ${selectionLabel}: ${imported} added${
    ignored ? `, ${ignored} ignored.` : "."
  }`;
  renderTraySummary();
}

function renderVoiceSelect() {
  elements.voiceSelect.innerHTML = "";
  elements.voiceSelect.disabled = false;

  if (!reader.isSupported()) {
    const unsupportedOption = document.createElement("option");
    unsupportedOption.textContent = "Speech unavailable";
    elements.voiceSelect.appendChild(unsupportedOption);
    elements.voiceSelect.disabled = true;
    return;
  }

  if (!state.voices.length) {
    const loadingOption = document.createElement("option");
    loadingOption.textContent = "Loading browser voices...";
    elements.voiceSelect.appendChild(loadingOption);
    elements.voiceSelect.disabled = true;
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const voice of state.voices) {
    const option = document.createElement("option");
    const isGoogleVoice = /google/i.test(`${voice.name} ${voice.voiceURI}`);

    option.value = voice.voiceURI;
    option.textContent = `${voice.name} (${voice.lang})${isGoogleVoice ? " • Google" : ""}`;
    fragment.appendChild(option);
  }

  elements.voiceSelect.appendChild(fragment);
  elements.voiceSelect.value = state.selectedVoiceURI;
}

function renderVoiceStatus() {
  if (!reader.isSupported()) {
    elements.voiceStatus.textContent =
      "Speech synthesis is not supported in this browser.";
    return;
  }

  if (!state.voices.length) {
    elements.voiceStatus.textContent = "Waiting for browser voices...";
    return;
  }

  const voice = getSelectedVoice();

  if (!voice) {
    elements.voiceStatus.textContent = "No speech voice is available yet.";
    return;
  }

  const isGoogleVoice = /google/i.test(`${voice.name} ${voice.voiceURI}`);
  elements.voiceStatus.textContent = isGoogleVoice
    ? `Using Google voice: ${voice.name}`
    : `Using browser voice: ${voice.name}`;
}

function refreshVoices() {
  if (!reader.isSupported()) {
    renderVoiceStatus();
    renderTransportState();
    return;
  }

  state.voices = reader.getVoices();
  const preferredVoice = pickPreferredVoice(state.voices, state.selectedVoiceURI);

  if (preferredVoice) {
    state.selectedVoiceURI = preferredVoice.voiceURI;
    localStorage.setItem(STORAGE_KEYS.voice, state.selectedVoiceURI);
  }

  renderVoiceSelect();
  syncSelectedVoice();
  renderVoiceStatus();
  renderTransportState();
}

function getSelectedVoice() {
  return (
    state.voices.find((voice) => voice.voiceURI === state.selectedVoiceURI) ??
    pickPreferredVoice(state.voices, state.selectedVoiceURI)
  );
}

function syncSelectedVoice() {
  const selectedVoice = getSelectedVoice();
  reader.setVoice(selectedVoice ?? null);
  reader.setRate(state.rate);

  if (selectedVoice) {
    elements.voiceSelect.value = selectedVoice.voiceURI;
  }
}

function renderReaderContext() {
  if (!state.importedFiles.length) {
    elements.readerContextTitle.textContent = "Ready for Markdown";
    elements.readerContextDetail.textContent =
      "Import files to begin reading in a focused full-screen view.";
    return;
  }

  if (!state.queue.length) {
    elements.readerContextTitle.textContent = `${state.importedFiles.length} file${
      state.importedFiles.length === 1 ? "" : "s"
    } loaded`;
    elements.readerContextDetail.textContent =
      "The library is ready, but there are no readable blocks in the current selection.";
    return;
  }

  const currentDocument = getCurrentDocumentRecord();
  const currentSection = getCurrentSection();
  const currentItem = getCurrentQueueItem();
  const positionLabel = `Block ${(currentItem?.queueIndex ?? 0) + 1} of ${state.queue.length}`;

  elements.readerContextTitle.textContent =
    currentDocument?.title ?? "Reading queue";
  elements.readerContextDetail.textContent = currentSection
    ? `${formatPlaybackStatus(state.playbackStatus)} • ${currentSection.title} • ${positionLabel}`
    : `${formatPlaybackStatus(state.playbackStatus)} • ${positionLabel}`;
}

function renderTransportState() {
  const hasQueue = state.queue.length > 0;
  const speechAvailable = reader.isSupported() && state.voices.length > 0;
  const canPlay = hasQueue && speechAvailable;
  const isPlaying = state.playbackStatus === "playing";
  const isPaused = state.playbackStatus === "paused";
  const currentDocument = getCurrentDocumentRecord();
  const currentSection = getCurrentSection();
  const currentVoice = getSelectedVoice();

  elements.transportBar.dataset.state = state.playbackStatus;
  elements.playToggleButton.textContent = isPlaying
    ? "Pause"
    : isPaused
      ? "Resume"
      : "Play";
  elements.playToggleButton.disabled = !canPlay;
  elements.playToggleButton.classList.toggle("is-active", isPlaying);
  elements.prevButton.disabled = !hasQueue || state.currentQueueIndex <= 0;
  elements.nextButton.disabled =
    !hasQueue || state.currentQueueIndex >= Math.max(state.queue.length - 1, 0);
  elements.nextSectionButton.disabled = !hasQueue || !hasUpcomingSection();
  elements.skipButton.disabled =
    !hasQueue || state.currentQueueIndex >= Math.max(state.queue.length - 1, 0);
  elements.stopButton.disabled =
    !hasQueue || (state.playbackStatus === "idle" && state.currentQueueIndex === 0);
  elements.transportStatus.textContent = formatPlaybackStatus(state.playbackStatus);
  elements.transportVoice.textContent = currentVoice?.name
    ? currentVoice.name
    : reader.isSupported()
      ? "Waiting..."
      : "Unavailable";
  elements.transportRate.textContent = `${state.rate.toFixed(1)}x`;

  if (!hasQueue) {
    elements.transportPosition.textContent = "0 / 0";
    elements.transportPositionDetail.textContent = state.importedFiles.length
      ? "No readable blocks in the current library."
      : "Pick a block or import files to begin.";
    scheduleReaderMetricsUpdate();
    renderAppShell();
    return;
  }

  elements.transportPosition.textContent = `${state.currentQueueIndex + 1} / ${state.queue.length}`;
  elements.transportPositionDetail.textContent = currentSection
    ? `${currentDocument?.title ?? "Reading queue"} • ${currentSection.title}`
    : currentDocument?.title ?? "Reading queue";
  scheduleReaderMetricsUpdate();
}

function renderTimeSummary() {
  const totalTime = state.queue.reduce((sum, item) => sum + item.estimatedMs, 0);

  if (!state.queue.length) {
    elements.totalTime.textContent = formatDuration(0);
    elements.remainingTime.textContent = formatDuration(0);
    elements.fileTime.textContent = formatDuration(0);
    return;
  }

  let remainingTime = 0;
  let currentFileRemaining = 0;
  const currentItem = getCurrentQueueItem() ?? state.queue[0];

  for (let index = state.currentQueueIndex; index < state.queue.length; index += 1) {
    const item = state.queue[index];
    remainingTime += item.estimatedMs;

    if (item.fileId === currentItem.fileId) {
      currentFileRemaining += item.estimatedMs;
    } else if (currentFileRemaining > 0) {
      break;
    }
  }

  elements.totalTime.textContent = formatDuration(totalTime);
  elements.remainingTime.textContent = formatDuration(remainingTime);
  elements.fileTime.textContent = formatDuration(currentFileRemaining);
}

function togglePlayback() {
  if (!state.queue.length || !reader.isSupported()) {
    return;
  }

  if (state.playbackStatus === "playing") {
    reader.pause();
    return;
  }

  reader.setQueue(state.queue);
  reader.play(state.currentQueueIndex);
}

function syncReaderFocus({ scrollMode = "none" } = {}) {
  elements.readerContent
    .querySelectorAll(".md-block.is-active")
    .forEach((block) => block.classList.remove("is-active"));

  elements.libraryNav
    .querySelectorAll(".nav-button.is-active")
    .forEach((button) => button.classList.remove("is-active"));

  elements.sectionNav
    .querySelectorAll(".nav-button.is-active")
    .forEach((button) => button.classList.remove("is-active"));

  if (!state.queue.length) {
    renderReaderContext();
    renderTransportState();
    renderTraySummary();
    return;
  }

  const currentItem = getCurrentQueueItem();
  const activeBlock = currentItem
    ? elements.readerContent.querySelector(`[data-block-id="${currentItem.blockId}"]`)
    : null;
  const activeFileButton = currentItem
    ? elements.libraryNav.querySelector(`[data-file-id="${currentItem.fileId}"]`)
    : null;
  const activeSectionButton = currentItem?.sectionId
    ? elements.sectionNav.querySelector(`[data-section-id="${currentItem.sectionId}"]`)
    : null;

  activeBlock?.classList.add("is-active");
  activeFileButton?.classList.add("is-active");
  activeSectionButton?.classList.add("is-active");

  if (scrollMode !== "none" && activeBlock) {
    scrollBlockIntoSafeZone(activeBlock, { behavior: scrollMode });
  }

  if (state.activeDrawer === "library") {
    activeFileButton?.scrollIntoView({
      behavior: scrollMode === "smooth" ? "smooth" : "auto",
      block: "nearest",
      inline: "nearest",
    });
  }

  if (state.activeDrawer === "sections") {
    activeSectionButton?.scrollIntoView({
      behavior: scrollMode === "smooth" ? "smooth" : "auto",
      block: "nearest",
      inline: "nearest",
    });
  }

  renderReaderContext();
  renderTransportState();
  renderTraySummary();
}

function focusQueueIndex(queueIndex, { scrollMode = "smooth" } = {}) {
  if (!state.queue.length) {
    return;
  }

  const clampedIndex = clamp(queueIndex, 0, state.queue.length - 1);
  const wasPlaying = state.playbackStatus === "playing";

  if (state.playbackStatus === "paused") {
    reader.stop();
  }

  state.currentQueueIndex = clampedIndex;
  syncReaderFocus({ scrollMode });
  renderTimeSummary();

  if (wasPlaying) {
    reader.setQueue(state.queue);
    reader.play(state.currentQueueIndex, { restart: true });
  }
}

function stopAndReset() {
  reader.stop();

  if (!state.queue.length) {
    return;
  }

  state.currentQueueIndex = 0;
  syncReaderFocus({ scrollMode: "auto" });
  renderTimeSummary();
}

function shiftQueuePosition(delta) {
  if (!state.queue.length) {
    return;
  }

  focusQueueIndex(state.currentQueueIndex + delta, { scrollMode: "smooth" });
}

function jumpToNextSection() {
  if (!state.queue.length) {
    return;
  }

  const nextSection = state.sections.find((section) => {
    const queueIndex = state.queueIndexBySectionId.get(section.id);
    return Number.isInteger(queueIndex) && queueIndex > state.currentQueueIndex;
  });

  if (!nextSection) {
    return;
  }

  focusQueueIndex(state.queueIndexBySectionId.get(nextSection.id), {
    scrollMode: "smooth",
  });
}

function skipAhead() {
  if (!state.queue.length) {
    return;
  }

  let targetIndex = state.currentQueueIndex;
  let consumedMs = 0;

  while (targetIndex < state.queue.length - 1 && consumedMs < SKIP_AHEAD_MS) {
    consumedMs += state.queue[targetIndex].estimatedMs;
    targetIndex += 1;
  }

  focusQueueIndex(targetIndex, { scrollMode: "smooth" });
}

function hasUpcomingSection() {
  return state.sections.some((section) => {
    const queueIndex = state.queueIndexBySectionId.get(section.id);
    return Number.isInteger(queueIndex) && queueIndex > state.currentQueueIndex;
  });
}

function getCurrentQueueItem() {
  if (!state.queue.length) {
    return null;
  }

  return state.queue[clamp(state.currentQueueIndex, 0, state.queue.length - 1)] ?? null;
}

function getCurrentDocumentRecord() {
  const currentItem = getCurrentQueueItem();
  return currentItem ? state.documentByFileId.get(currentItem.fileId) ?? null : null;
}

function getCurrentSection() {
  const currentItem = getCurrentQueueItem();
  return currentItem?.sectionId
    ? state.sectionById.get(currentItem.sectionId) ?? null
    : null;
}

function formatPlaybackStatus(status) {
  if (status === "playing") {
    return "Playing";
  }

  if (status === "paused") {
    return "Paused";
  }

  return "Ready";
}

function scheduleReaderMetricsUpdate() {
  if (metricsFrame) {
    window.cancelAnimationFrame(metricsFrame);
  }

  metricsFrame = window.requestAnimationFrame(() => {
    metricsFrame = 0;
    updateReaderMetrics();
  });
}

function updateReaderMetrics() {
  const viewportHeight = elements.readerScroll.clientHeight;
  const controlsHeight = elements.transportBar.offsetHeight;
  const safeTop = Math.max(24, Math.round(viewportHeight * READER_SAFE_TOP_RATIO));
  const minimumBottomBuffer = Math.max(84, Math.round(viewportHeight * 0.24));
  const safeBottom = Math.max(
    safeTop + 48,
    Math.min(
      viewportHeight - 24,
      Math.max(safeTop + 96, viewportHeight - minimumBottomBuffer),
    ),
  );
  const anchorOffset = Math.max(36, Math.round(viewportHeight * READER_ANCHOR_RATIO));

  state.readerMetrics = {
    anchorOffset,
    controlsHeight,
    safeBottom,
    safeTop,
    viewportHeight,
  };

  elements.readerShell.style.setProperty("--transport-height", `${controlsHeight}px`);
}

function scrollBlockIntoSafeZone(block, { behavior = "smooth" } = {}) {
  const container = elements.readerScroll;

  if (!block || !container) {
    return;
  }

  if (!state.readerMetrics.viewportHeight || !state.readerMetrics.controlsHeight) {
    updateReaderMetrics();
  }

  const containerRect = container.getBoundingClientRect();
  const blockRect = block.getBoundingClientRect();
  const currentScrollTop = container.scrollTop;
  const blockTop = blockRect.top - containerRect.top + currentScrollTop;
  const blockBottom = blockTop + blockRect.height;
  const safeTop = currentScrollTop + state.readerMetrics.safeTop;
  const safeBottom = currentScrollTop + state.readerMetrics.safeBottom;
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  let targetScrollTop = null;

  if (blockTop < safeTop) {
    targetScrollTop = blockTop - state.readerMetrics.anchorOffset;
  } else if (blockBottom > safeBottom) {
    const minimumToReveal = blockBottom - state.readerMetrics.safeBottom;
    const preferredAnchor = blockTop - state.readerMetrics.anchorOffset;
    targetScrollTop = Math.max(minimumToReveal, preferredAnchor);
  }

  if (targetScrollTop === null) {
    return;
  }

  container.scrollTo({
    behavior,
    top: clamp(targetScrollTop, 0, maxScrollTop),
  });
}
