/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Camera, FolderOpen, LayoutGrid, LogOut, NotebookPen, QrCode, Settings } from 'lucide-react';
import { CollaNoteStudio } from './components/CollaNoteStudio';
import { LibraryView } from './components/LibraryView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { P2PTransferModal } from './components/P2PTransferModal';
import { PandaImage } from './components/PandaImage';
import { PdfBookReader } from './components/PdfBookReader';
import { ScannerWorkspace } from './components/ScannerWorkspace';
import { SettingsView } from './components/SettingsView';
import { ToolsHub } from './components/ToolsHub';
import { ToolWorkspace } from './components/ToolWorkspace';
import { WelcomeScreen } from './components/WelcomeScreen';
import { PANDA_ASSETS, PDF24_TOOLS } from './constants/assets';
import {
  clearAllDocuments,
  deleteDocument,
  getAllDocuments,
  loadActiveScanDraft,
  loadFavorites,
  loadPreferences,
  loadSignatures,
  renameDocument,
  saveDocument,
  saveFavorites,
  savePreferences,
  saveSignatures,
  updateDocumentMeta,
} from './lib/storage';
import { AppBackNavController, installAppBackNavigation } from './lib/appBackNav';
import { hydrateCustomFonts, preloadEssentialDocumentFonts } from './lib/fontManager';
import {
  AppTab,
  IncomingNotePayload,
  SavedDocument,
  SavedSignature,
  ToolId,
  UserPreferences,
} from './types';

interface AppNavEntry {
  tab: AppTab;
  tool: Exclude<ToolId, 'scan' | 'reader'> | null;
  toolInitialDoc: SavedDocument | null;
  readerInitialDoc: SavedDocument | null;
  returnTab: AppTab;
}

const NAV_TABS: { id: AppTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'tools', label: 'Công cụ', icon: LayoutGrid },
  { id: 'reader', label: 'Đọc tệp', icon: BookOpen },
  { id: 'scan', label: 'Quét ngay', icon: Camera },
  { id: 'note', label: 'Ghi chú', icon: NotebookPen },
  { id: 'library', label: 'Thư viện', icon: FolderOpen },
  { id: 'settings', label: 'Cài đặt', icon: Settings },
];

export default function App() {
  const [showWelcome, setShowWelcome] = useState(true);
  const [activeTab, setActiveTab] = useState<AppTab>('tools');
  const [activeTool, setActiveTool] = useState<Exclude<ToolId, 'scan' | 'reader'> | null>(null);
  const [toolInitialDoc, setToolInitialDoc] = useState<SavedDocument | null>(null);
  const [readerInitialDoc, setReaderInitialDoc] = useState<SavedDocument | null>(null);
  const [toolReturnTab, setToolReturnTab] = useState<AppTab>('tools');
  const [pendingNotePayload, setPendingNotePayload] = useState<IncomingNotePayload | null>(null);

  // Direct P2P QR / 6-digit Transfer modal state
  const [p2pOpen, setP2pOpen] = useState(false);
  const [p2pDocToSend, setP2pDocToSend] = useState<SavedDocument | null>(null);
  const [p2pJoinCode, setP2pJoinCode] = useState<string | null>(null);

  const [documents, setDocuments] = useState<SavedDocument[]>([]);
  const [signatures, setSignatures] = useState<SavedSignature[]>(() => loadSignatures());
  const [preferences, setPreferences] = useState<UserPreferences>(() => loadPreferences());
  const [favorites, setFavorites] = useState<ToolId[]>(() => loadFavorites());
  const [scanDraftCount, setScanDraftCount] = useState<number>(0);

  const [toast, setToast] = useState<string | null>(null);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const backNavCtrlRef = useRef<AppBackNavController | null>(null);

  const navHistoryRef = useRef<AppNavEntry[]>([
    {
      tab: 'tools',
      tool: null,
      toolInitialDoc: null,
      readerInitialDoc: null,
      returnTab: 'tools',
    },
  ]);

  const applyNavEntry = useCallback((entry: AppNavEntry) => {
    setActiveTab(entry.tab);
    setActiveTool(entry.tool);
    setToolInitialDoc(entry.toolInitialDoc);
    setReaderInitialDoc(entry.readerInitialDoc);
    setToolReturnTab(entry.returnTab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const pushNavEntry = useCallback(
    (next: AppNavEntry) => {
      const stack = navHistoryRef.current;
      const top = stack[stack.length - 1];
      const sameScreen =
        top &&
        top.tab === next.tab &&
        top.tool === next.tool &&
        top.toolInitialDoc?.id === next.toolInitialDoc?.id &&
        top.readerInitialDoc?.id === next.readerInitialDoc?.id;
      if (!sameScreen) {
        stack.push(next);
        if (stack.length > 40) stack.shift();
      }
      backNavCtrlRef.current?.rearmSentinel();
      applyNavEntry(next);
    },
    [applyNavEntry]
  );

  const notify = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    const ctrl = installAppBackNavigation({
      onRouteBack: () => {
        const stack = navHistoryRef.current;
        if (stack.length > 1) {
          stack.pop();
          const prev = stack[stack.length - 1];
          if (prev) {
            applyNavEntry(prev);
            return true;
          }
        }
        const cur = stack[0];
        if (cur && (cur.tab !== 'tools' || cur.tool !== null)) {
          const home: AppNavEntry = {
            tab: 'tools',
            tool: null,
            toolInitialDoc: null,
            readerInitialDoc: null,
            returnTab: 'tools',
          };
          navHistoryRef.current = [home];
          applyNavEntry(home);
          return true;
        }
        return false;
      },
      onPromptExit: () => {
        setShowExitConfirm(true);
      },
    });
    backNavCtrlRef.current = ctrl;
    return () => {
      ctrl.cleanup();
      if (backNavCtrlRef.current === ctrl) {
        backNavCtrlRef.current = null;
      }
    };
  }, [applyNavEntry]);

  const handleStayInApp = useCallback(() => {
    setShowExitConfirm(false);
    backNavCtrlRef.current?.rearmSentinel();
  }, []);

  const handleConfirmExitApp = useCallback(() => {
    setShowExitConfirm(false);
    backNavCtrlRef.current?.exitApp();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshDocuments = useCallback(async () => {
    const docs = await getAllDocuments();
    setDocuments(docs);
  }, []);

  useEffect(() => {
    preloadEssentialDocumentFonts();
    hydrateCustomFonts().catch(() => {});
    refreshDocuments();
    loadActiveScanDraft().then((draft) => {
      if (draft && (draft.pages.length > 0 || draft.idFrontUrl || draft.idBackUrl)) {
        setScanDraftCount(draft.pages.length || 1);
      }
    });

    // Deep-link auto-join when user scans a PandaPDF P2P QR code (?p2p=123456)
    try {
      const url = new URL(window.location.href);
      const p2pParam = url.searchParams.get('p2p')?.replace(/\D/g, '') || '';
      if (p2pParam.length === 6) {
        setShowWelcome(false);
        setP2pDocToSend(null);
        setP2pJoinCode(p2pParam);
        setP2pOpen(true);
        url.searchParams.delete('p2p');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch {
      // Ignore malformed URLs on file://
    }
  }, [refreshDocuments]);

  const openP2PModal = useCallback((docToSend?: SavedDocument | null) => {
    setP2pJoinCode(null);
    setP2pDocToSend(docToSend ?? null);
    setP2pOpen(true);
  }, []);

  const handleSaveDocument = useCallback(
    async (doc: SavedDocument) => {
      await saveDocument(doc);
      await refreshDocuments();
    },
    [refreshDocuments]
  );

  const handleDeleteDocument = useCallback(
    async (id: string) => {
      await deleteDocument(id);
      await refreshDocuments();
      notify('Đã xóa tài liệu khỏi Thư viện.');
    },
    [refreshDocuments, notify]
  );

  const handleRenameDocument = useCallback(
    async (id: string, newName: string) => {
      await renameDocument(id, newName);
      await refreshDocuments();
      notify('Đã đổi tên tài liệu.');
    },
    [refreshDocuments, notify]
  );

  const handleUpdateDocumentMeta = useCallback(
    async (id: string, patch: Partial<Pick<SavedDocument, 'name' | 'category' | 'ocrText'>>) => {
      await updateDocumentMeta(id, patch);
      await refreshDocuments();
    },
    [refreshDocuments]
  );

  const handleClearLibrary = useCallback(async () => {
    await clearAllDocuments();
    await refreshDocuments();
    notify('Đã dọn sạch toàn bộ Thư viện ngoại tuyến.');
  }, [refreshDocuments, notify]);

  const handleSaveSignature = useCallback((sig: SavedSignature) => {
    setSignatures((prev) => {
      const next = [sig, ...prev];
      saveSignatures(next);
      return next;
    });
  }, []);

  const handleDeleteSignature = useCallback(
    (id: string) => {
      setSignatures((prev) => {
        const next = prev.filter((s) => s.id !== id);
        saveSignatures(next);
        return next;
      });
      notify('Đã xóa chữ ký.');
    },
    [notify]
  );

  const handleUpdatePreferences = useCallback(
    (next: UserPreferences) => {
      setPreferences(next);
      savePreferences(next);
      notify('Đã lưu cài đặt mặc định.');
    },
    [notify]
  );

  const handleToggleFavorite = useCallback((toolId: ToolId) => {
    setFavorites((prev) => {
      const exists = prev.includes(toolId);
      const next = exists ? prev.filter((id) => id !== toolId) : [...prev, toolId];
      saveFavorites(next);
      return next;
    });
  }, []);

  const handleSelectTool = useCallback(
    (toolId: ToolId) => {
      if (toolId === 'scan') {
        pushNavEntry({
          tab: 'scan',
          tool: null,
          toolInitialDoc: null,
          readerInitialDoc: null,
          returnTab: 'tools',
        });
      } else if (toolId === 'reader') {
        pushNavEntry({
          tab: 'reader',
          tool: null,
          toolInitialDoc: null,
          readerInitialDoc: null,
          returnTab: 'tools',
        });
      } else {
        pushNavEntry({
          tab: 'tools',
          tool: toolId,
          toolInitialDoc: null,
          readerInitialDoc: null,
          returnTab: 'tools',
        });
      }
    },
    [pushNavEntry]
  );

  const handleOpenToolWithDoc = useCallback(
    (toolId: ToolId, doc: SavedDocument) => {
      if (toolId === 'scan') {
        pushNavEntry({
          tab: 'scan',
          tool: null,
          toolInitialDoc: null,
          readerInitialDoc: null,
          returnTab: activeTab,
        });
        return;
      }
      if (toolId === 'reader') {
        pushNavEntry({
          tab: 'reader',
          tool: null,
          toolInitialDoc: null,
          readerInitialDoc: doc,
          returnTab: activeTab,
        });
        return;
      }
      pushNavEntry({
        tab: 'tools',
        tool: toolId,
        toolInitialDoc: doc,
        readerInitialDoc: null,
        returnTab: activeTab,
      });
    },
    [activeTab, pushNavEntry]
  );

  const handleOpenInReader = useCallback(
    (doc: SavedDocument) => {
      pushNavEntry({
        tab: 'reader',
        tool: null,
        toolInitialDoc: null,
        readerInitialDoc: doc,
        returnTab: activeTab,
      });
    },
    [activeTab, pushNavEntry]
  );

  const handleSendToNote = useCallback(
    (payload: { title?: string; text?: string; imageDataUrl?: string }) => {
      setPendingNotePayload({
        id: Date.now() + Math.random(),
        ...payload,
      });
      pushNavEntry({
        tab: 'note',
        tool: null,
        toolInitialDoc: null,
        readerInitialDoc: null,
        returnTab: activeTab,
      });
    },
    [activeTab, pushNavEntry]
  );

  const handleNavTab = (tab: AppTab) => {
    if (tab === 'tools') {
      // Returning to root 'Công cụ' tab cleanly resets stack base if already on another tab
      pushNavEntry({
        tab: 'tools',
        tool: null,
        toolInitialDoc: null,
        readerInitialDoc: null,
        returnTab: 'tools',
      });
      return;
    }
    pushNavEntry({
      tab,
      tool: null,
      toolInitialDoc: null,
      readerInitialDoc: tab === 'reader' ? readerInitialDoc : null,
      returnTab: 'tools',
    });
  };

  const handleBackFromTool = useCallback(() => {
    const stack = navHistoryRef.current;
    if (stack.length > 1) {
      stack.pop();
      const prev = stack[stack.length - 1];
      if (prev) {
        applyNavEntry(prev);
        return;
      }
    }
    const fallback: AppNavEntry = {
      tab: toolReturnTab,
      tool: null,
      toolInitialDoc: null,
      readerInitialDoc: null,
      returnTab: 'tools',
    };
    navHistoryRef.current = [fallback];
    applyNavEntry(fallback);
  }, [applyNavEntry, toolReturnTab]);

  const toolBackLabel =
    toolReturnTab === 'library'
      ? 'Thư viện'
      : toolReturnTab === 'scan'
      ? 'Quét tài liệu'
      : 'Công cụ';

  const totalBytes = useMemo(
    () => documents.reduce((acc, d) => acc + d.sizeBytes, 0),
    [documents]
  );

  if (showWelcome) {
    return (
      <WelcomeScreen
        onStart={() => {
          setShowWelcome(false);
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F9F5] text-[#1C2420]">
      {/* Top Bar: Compact 48px mobile bar, wide 3-zone desktop/tablet contract */}
      <header className="sticky top-0 z-30 h-12 md:h-16 bg-white/90 backdrop-blur-md border-b border-[#E2EAE0]">
        <div className="max-w-[1440px] mx-auto h-full px-3.5 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => {
              setShowWelcome(true);
              window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
            }}
            className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-[#1C2420] whitespace-nowrap shrink-0 flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2F855A] rounded-lg"
          >
            <span className="w-8 h-8 rounded-full overflow-hidden bg-white shrink-0 flex items-center justify-center">
              <PandaImage
                src={PANDA_ASSETS.icon}
                alt="PandaPDF"
                className="w-full h-full object-cover scale-[1.18]"
              />
            </span>
            <span>PandaPDF</span>
          </button>

          {/* Zone 2: 4 Clean Single-Line Nav Links (Desktop) */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-semibold">
            {NAV_TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleNavTab(tab.id)}
                  className={`py-1.5 whitespace-nowrap shrink-0 transition-colors border-b-2 inline-flex items-center gap-1.5 ${
                    isActive
                      ? 'text-[#2F855A] border-[#2F855A]'
                      : 'text-[#56655C] border-transparent hover:text-[#1C2420]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.id === 'scan' && scanDraftCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-md bg-[#2F855A] text-white text-[10px] font-mono leading-none">
                      {scanDraftCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Primary Actions (Chuyển QR + Quét tài liệu) */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openP2PModal(null)}
              title="Chuyển file nhanh giữa Điện thoại & Máy tính (QR / 6 số)"
              className="min-h-[36px] md:min-h-[42px] px-2.5 md:px-3.5 rounded-xl bg-[#E6F4EC] text-[#246A47] hover:bg-[#D5ECDF] active:scale-[0.98] text-xs md:text-sm font-bold transition-all whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <QrCode className="w-4 h-4 text-[#2F855A] shrink-0" />
              <span className="hidden sm:inline">Chuyển QR</span>
            </button>
            <button
              type="button"
              onClick={() => handleNavTab('scan')}
              className="min-h-[36px] md:min-h-[42px] px-3.5 md:px-4 rounded-xl bg-[#2F855A] text-white text-xs md:text-sm font-bold hover:bg-[#246A47] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <Camera className="w-4 h-4 shrink-0" />
              <span>Quét tài liệu</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container: Wide PC/Tablet, Vertical Portrait Mobile */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-5 lg:px-6 pt-3 sm:pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-8">
        {activeTab === 'tools' && !activeTool && (
          <ToolsHub
            docCount={documents.length}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            onSelectTool={handleSelectTool}
            onQuickScan={() => handleNavTab('scan')}
            onOpenLibrary={() => handleNavTab('library')}
          />
        )}

        {activeTab === 'tools' && activeTool && (
          <ToolWorkspace
            key={`${activeTool}:${toolInitialDoc?.id ?? 'new'}`}
            toolId={activeTool}
            initialDoc={toolInitialDoc}
            libraryDocs={documents}
            signatures={signatures}
            preferences={preferences}
            backLabel={toolBackLabel}
            onBack={handleBackFromTool}
            onSaveDocument={handleSaveDocument}
            onSaveSignature={handleSaveSignature}
            onOpenToolWithDoc={handleOpenToolWithDoc}
            onSendToNote={handleSendToNote}
            onNotify={notify}
          />
        )}

        {activeTab === 'reader' && (
          <PdfBookReader
            initialDoc={readerInitialDoc}
            libraryDocs={documents}
            onSaveDocument={handleSaveDocument}
            onNotify={notify}
          />
        )}

        {activeTab === 'scan' && (
          <ScannerWorkspace
            preferences={preferences}
            onSaveDocument={handleSaveDocument}
            onOpenToolWithDoc={handleOpenToolWithDoc}
            onSendToNote={handleSendToNote}
            onDraftCountChange={setScanDraftCount}
            onNotify={notify}
          />
        )}

        {activeTab === 'note' && (
          <CollaNoteStudio
            incomingPayload={pendingNotePayload}
            onConsumeIncoming={() => setPendingNotePayload(null)}
            onSaveDocument={handleSaveDocument}
            onNotify={notify}
          />
        )}

        {activeTab === 'library' && (
          <LibraryView
            documents={documents}
            onQuickScan={() => handleNavTab('scan')}
            onImportDocument={handleSaveDocument}
            onDeleteDocument={handleDeleteDocument}
            onRenameDocument={handleRenameDocument}
            onUpdateDocumentMeta={handleUpdateDocumentMeta}
            onOpenToolWithDoc={handleOpenToolWithDoc}
            onOpenInReader={handleOpenInReader}
            onOpenP2P={() => openP2PModal(null)}
            onSendViaP2P={(doc) => openP2PModal(doc)}
            onNotify={notify}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            preferences={preferences}
            signatures={signatures}
            docCount={documents.length}
            totalBytes={totalBytes}
            onUpdatePreferences={handleUpdatePreferences}
            onSaveSignature={handleSaveSignature}
            onDeleteSignature={handleDeleteSignature}
            onClearLibrary={handleClearLibrary}
          />
        )}
      </main>

      {/* Minimal Desktop Footer */}
      <footer className="hidden md:block border-t border-[#E2EAE0] bg-white/60">
        <div className="max-w-[1440px] mx-auto px-5 lg:px-6 py-2 flex items-center justify-between text-[11px] text-[#7E8D83]">
          <span>PandaPDF</span>
          <span>{PDF24_TOOLS.length} công cụ PDF &amp; PPT · Ghi chú kiểu CollaNote · Chuyển file P2P</span>
        </div>
      </footer>

      {/* Fixed Mobile Bottom Tab Bar (60px height — keeps aggregate sticky height <= 15% of mobile viewport) */}
      <nav
        aria-label="Điều hướng chính"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E2EAE0] pb-safe"
      >
        <div className="grid grid-cols-6 items-center h-[60px]">
          {NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleNavTab(tab.id)}
                className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  isActive ? 'text-[#2F855A]' : 'text-[#66756C]'
                }`}
              >
                <span className="relative">
                  <Icon className={`w-[22px] h-[22px] ${isActive ? 'stroke-[2.4]' : 'stroke-[1.9]'}`} />
                  {tab.id === 'scan' && scanDraftCount > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#2F855A] text-white text-[9px] font-bold flex items-center justify-center">
                      {scanDraftCount}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Exit App Confirmation Dialog (when pressing Back at the root screen) */}
      {showExitConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="exit-app-dialog-title"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
          onClick={handleStayInApp}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-white border border-[#E2EAE0] p-6 space-y-4 shadow-2xl animate-sheet-up"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#EEF3EC] text-[#2F855A] flex items-center justify-center shrink-0">
                <LogOut className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3
                  id="exit-app-dialog-title"
                  className="text-base font-extrabold text-[#1C2420]"
                >
                  Thoát PandaPDF?
                </h3>
                <p className="text-xs sm:text-sm text-[#56655C] leading-relaxed">
                  Bạn có muốn thoát ứng dụng không?
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleStayInApp}
                className="min-h-[44px] px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.98] text-white text-sm font-bold transition-all whitespace-nowrap"
              >
                Ở lại
              </button>
              <button
                type="button"
                onClick={handleConfirmExitApp}
                className="min-h-[44px] px-4 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] hover:bg-[#FEE2E2] hover:border-[#FCA5A5] hover:text-[#B91C1C] active:scale-[0.98] text-[#1C2420] text-sm font-bold transition-all whitespace-nowrap"
              >
                Thoát ứng dụng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-intrusive Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] rounded-2xl bg-[#1C2420] text-white px-4 py-2.5 text-xs sm:text-sm font-semibold shadow-lg animate-sheet-up"
        >
          {toast}
        </div>
      )}

      <P2PTransferModal
        open={p2pOpen}
        onClose={() => {
          setP2pOpen(false);
          setP2pDocToSend(null);
          setP2pJoinCode(null);
        }}
        documents={documents}
        initialDocToSend={p2pDocToSend}
        initialJoinCode={p2pJoinCode}
        onReceiveDocument={handleSaveDocument}
        onOpenDocument={handleOpenInReader}
        onNotify={notify}
      />

      <OfflineIndicator />
    </div>
  );
}
