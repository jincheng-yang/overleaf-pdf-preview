// ==UserScript==
// @name         Overleaf responsive native PDF embed in left preview pane
// @version      2026.04.22.1613
// @match        https://www.overleaf.com/project/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  const STYLE_ID = 'overleaf-native-left-pdf-style';
  const HOST_CLASS = 'overleaf-native-left-pdf-host';
  const FRAME_CLASS = 'overleaf-native-left-pdf-frame';
  const MIN_HEIGHT = 360;
  const BOTTOM_GAP = 12;

  let scheduled = false;
  let activeKey = '';
  let activeBlobUrl = '';
  let pendingSourceUrl = '';

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .file-view-pdf.${HOST_CLASS} {
        display: block !important;
        position: relative !important;
        box-sizing: border-box !important;
        width: 100% !important;
        max-width: 100% !important;
        min-width: 0 !important;
        height: var(--overleaf-native-left-pdf-height, ${MIN_HEIGHT}px) !important;
        min-height: ${MIN_HEIGHT}px !important;
        overflow: hidden !important;
        background: white !important;
      }

      .file-view-pdf.${HOST_CLASS} > iframe.${FRAME_CLASS} {
        display: block !important;
        width: 100% !important;
        height: 100% !important;
        border: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        background: white !important;
      }
    `;

    document.head.appendChild(style);
  }

  function isVisible(element) {
    if (!element?.isConnected) return false;

    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }

    return element.getClientRects().length > 0;
  }

  function getProjectId() {
    const metaProjectId = document
      .querySelector('meta[name="ol-project_id"]')
      ?.getAttribute('content');

    if (metaProjectId) return metaProjectId;

    const match = window.location.pathname.match(/\/project\/([^/?#]+)/);
    return match?.[1] || null;
  }

  function getSelectedPdfTreeItem() {
    for (const item of document.querySelectorAll(
      'li[role="treeitem"][aria-selected="true"]'
    )) {
      const label =
        item.getAttribute('aria-label')?.trim() ||
        item.querySelector('.item-name span')?.textContent?.trim() ||
        '';

      if (/\.pdf$/i.test(label)) {
        return item;
      }
    }

    return null;
  }

  function getVisiblePreview() {
    for (const fileView of document.querySelectorAll('.file-view')) {
      const preview = fileView.querySelector('.file-view-pdf');
      if (preview && isVisible(fileView) && isVisible(preview)) {
        return preview;
      }
    }

    return null;
  }

  function buildSourceUrl(projectId, fileId) {
    if (!projectId || !fileId) return null;
    return new URL(`/project/${projectId}/file/${fileId}`, window.location.origin)
      .href;
  }

  function getCurrentPdfInfo() {
    const selectedItem = getSelectedPdfTreeItem();
    if (!selectedItem) return null;

    const entity = selectedItem.querySelector(
      '.entity[data-file-type="file"][data-file-id]'
    );
    if (!entity) return null;

    const projectId = getProjectId();
    const fileId = entity.getAttribute('data-file-id') || null;
    const fileName =
      selectedItem.getAttribute('aria-label')?.trim() ||
      entity.querySelector('.item-name span')?.textContent?.trim() ||
      '';

    if (!/\.pdf$/i.test(fileName)) return null;

    const sourceUrl = buildSourceUrl(projectId, fileId);
    const preview = getVisiblePreview();

    if (!sourceUrl || !preview) return null;

    return {
      projectId,
      fileId,
      fileName,
      sourceUrl,
      preview,
    };
  }

  function updatePreviewGeometry(preview) {
    if (!preview?.isConnected) return;

    const rect = preview.getBoundingClientRect();
    const height = Math.max(
      MIN_HEIGHT,
      Math.floor(window.innerHeight - rect.top - BOTTOM_GAP)
    );

    preview.style.setProperty('--overleaf-native-left-pdf-height', `${height}px`);
  }

  function getOrCreateFrame(preview) {
    let frame = preview.querySelector(`iframe.${FRAME_CLASS}`);
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = FRAME_CLASS;
      frame.setAttribute('loading', 'eager');
      preview.replaceChildren(frame);
    }

    return frame;
  }

  function revokeActiveBlobUrl() {
    if (!activeBlobUrl) return;
    URL.revokeObjectURL(activeBlobUrl);
    activeBlobUrl = '';
  }

  function normalizePdfFileName(fileName) {
    const name = (fileName || '').trim();
    if (!name) return 'document.pdf';
    return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  }

  async function fetchPdfBlobUrl(sourceUrl, fileName) {
    const response = await fetch(sourceUrl, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const rawBlob = await response.blob();
    const normalizedName = normalizePdfFileName(fileName);
    const pdfBlob =
      rawBlob.type === 'application/pdf'
        ? rawBlob
        : new Blob([rawBlob], { type: 'application/pdf' });
    const pdfFile =
      typeof File === 'function'
        ? new File([pdfBlob], normalizedName, { type: 'application/pdf' })
        : pdfBlob;

    return URL.createObjectURL(pdfFile);
  }

  async function refreshPreview() {
    const info = getCurrentPdfInfo();
    if (!info) return;

    installStyles();
    info.preview.classList.add(HOST_CLASS);
    updatePreviewGeometry(info.preview);

    const frame = getOrCreateFrame(info.preview);
    frame.title = info.fileName || 'PDF preview';

    const key = [info.projectId, info.fileId, info.fileName, info.sourceUrl].join(
      '|'
    );

    if (activeKey === key && activeBlobUrl) {
      if (frame.dataset.src !== activeBlobUrl) {
        frame.dataset.src = activeBlobUrl;
        frame.src = activeBlobUrl;
      }
      return;
    }

    if (pendingSourceUrl === info.sourceUrl) {
      return;
    }

    pendingSourceUrl = info.sourceUrl;

    try {
      const blobUrl = await fetchPdfBlobUrl(info.sourceUrl, info.fileName);

      if (pendingSourceUrl !== info.sourceUrl) {
        URL.revokeObjectURL(blobUrl);
        return;
      }

      revokeActiveBlobUrl();
      activeBlobUrl = blobUrl;
      activeKey = key;
      frame.dataset.src = blobUrl;
      frame.src = blobUrl;

    } catch (error) {
    } finally {
      if (pendingSourceUrl === info.sourceUrl) {
        pendingSourceUrl = '';
      }
    }
  }

  function scheduleRefresh() {
    if (scheduled) return;

    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      void refreshPreview();
    });
  }

  const observer = new MutationObserver(() => {
    scheduleRefresh();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-selected', 'class'],
  });

  document.addEventListener('click', scheduleRefresh, true);
  document.addEventListener('keyup', scheduleRefresh, true);
  window.addEventListener('resize', scheduleRefresh, { passive: true });

  let startupChecks = 0;
  const startupTimer = window.setInterval(() => {
    scheduleRefresh();
    startupChecks += 1;
    if (startupChecks >= 12) {
      window.clearInterval(startupTimer);
    }
  }, 500);

  scheduleRefresh();
})();
