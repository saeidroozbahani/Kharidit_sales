import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react'; 
import { APP_CONFIG } from './config/appConfig.js';
import { CustomerForm } from './components/CustomerForm';
import { CustomerTypeSelector } from './components/CustomerTypeSelector';
import { FinalActions } from './components/FinalActions';
import { Hero } from './components/Hero';
import { Navbar } from './components/Navbar';
import { ProductCatalog } from './components/ProductCatalog';
import { ProjectInformation } from './components/ProjectInformation';
import { RequestSummary } from './components/RequestSummary';
import { SelectedProducts } from './components/SelectedProducts';
import { Stepper } from './components/Stepper';
import { CatalogFetchError, fetchStoreProductById } from './services/woocommerce';
import type {
  B2BCustomerInfo,
  B2PCustomerInfo,
  CustomerType,
  ProductItem,
  ProformaDraftState,
  ProjectInfo,
  RequestPayload,
} from './types/proforma';
import { formatShamsiDate } from './utils/formatters';
import {
  addOrIncrementProduct,
  generateTempRequestNumber,
  mergeImportedProduct,
  removeSelectedProduct,
  updateProductQuantity,
} from './utils/requestGenerator';
import { buildCleanSearchAfterImport, parseUrlProductImport } from './utils/urlImportParser';

interface UrlImportBanner {
  kind: 'loading' | 'success' | 'error';
  message: string;
}

const INITIAL_PROJECT_INFO: ProjectInfo = {
  projectTitle: '',
  projectType: '',
  city: '',
  requiredTimeframe: '',
  notes: '',
};

const INITIAL_B2B_INFO: B2BCustomerInfo = {
  companyName: '',
  nationalId: '',
  contactName: '',
  mobile: '',
  city: '',
  activityType: '',
  economicCode: '',
  contactRole: '',
  department: '',
  email: '',
  website: '',
};

const INITIAL_B2P_INFO: B2PCustomerInfo = {
  fullName: '',
  mobile: '',
  city: '',
  email: '',
  deliveryAddress: '',
  notes: '',
};

function createFreshDraft(): ProformaDraftState {
  return {
    currentStep: 1,
    customerType: null,
    selectedProducts: [],
    projectInfo: { ...INITIAL_PROJECT_INFO },
    b2bInfo: { ...INITIAL_B2B_INFO },
    b2pInfo: { ...INITIAL_B2P_INFO },
    requestNumber: generateTempRequestNumber(),
    createdAtIso: new Date().toISOString(),
  };
}

function loadDraftFromStorage(): ProformaDraftState {
  if (typeof window === 'undefined') return createFreshDraft();
  try {
    const raw = window.localStorage.getItem(APP_CONFIG.STORAGE_KEY);
    if (!raw) return createFreshDraft();
    const parsed = JSON.parse(raw) as Partial<ProformaDraftState>;
    const fresh = createFreshDraft();
    return {
      currentStep:
        typeof parsed.currentStep === 'number' && parsed.currentStep >= 1 && parsed.currentStep <= 6
          ? parsed.currentStep
          : 1,
      customerType:
        parsed.customerType === 'b2b' || parsed.customerType === 'b2p'
          ? parsed.customerType
          : null,
      selectedProducts: Array.isArray(parsed.selectedProducts) ? parsed.selectedProducts : [],
      projectInfo: { ...INITIAL_PROJECT_INFO, ...(parsed.projectInfo ?? {}) },
      b2bInfo: { ...INITIAL_B2B_INFO, ...(parsed.b2bInfo ?? {}) },
      b2pInfo: { ...INITIAL_B2P_INFO, ...(parsed.b2pInfo ?? {}) },
      requestNumber: parsed.requestNumber || fresh.requestNumber,
      createdAtIso: parsed.createdAtIso || fresh.createdAtIso,
    };
  } catch {
    return createFreshDraft();
  }
}

export default function App() {
  const [draft, setDraft] = useState<ProformaDraftState>(() => loadDraftFromStorage());
  const [maxVisitedStep, setMaxVisitedStep] = useState<number>(() => draft.currentStep);
  const [importBanner, setImportBanner] = useState<UrlImportBanner | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const importHandledRef = useRef(false);

  // Persist non-sensitive draft state locally in browser LocalStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }, [draft]);

  // Auto-import product(s) passed via URL (?product_id=...&quantity=...) from main kharidit.com store
  useEffect(() => {
    if (importHandledRef.current || typeof window === 'undefined') return;

    const parsed = parseUrlProductImport(window.location.search);
    if (!parsed.hasImportParams) return;

    importHandledRef.current = true;

    const cleanUrl = `${window.location.pathname}${buildCleanSearchAfterImport(window.location.search)}${window.location.hash}`;

    if (parsed.invalidReason || parsed.items.length === 0) {
      setImportBanner({
        kind: 'error',
        message: parsed.invalidReason ?? 'لینک انتقال محصول معتبر نیست.',
      });
      window.history.replaceState({}, '', cleanUrl);
      return;
    }

    const controller = new AbortController();
    setImportBanner({
      kind: 'loading',
      message: 'در حال دریافت اطلاعات محصول انتخاب‌شده از فروشگاه خرید آی‌تی...',
    });

    Promise.allSettled(
      parsed.items.map(async (item) => {
        const product = await fetchStoreProductById(item.productId, controller.signal);
        return { product, item };
      }),
    )
      .then((results) => {
        if (controller.signal.aborted) return;

        const fulfilled = results
          .filter(
            (r): r is PromiseFulfilledResult<{ product: ProductItem; item: (typeof parsed.items)[number] }> =>
              r.status === 'fulfilled',
          )
          .map((r) => r.value);

        const rejected = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );

        if (fulfilled.length > 0) {
          setDraft((prev) => {
            let nextSelected = prev.selectedProducts;
            for (const { product, item } of fulfilled) {
              nextSelected = mergeImportedProduct(nextSelected, product, item.quantity, {
                variationId: item.variationId,
              });
            }
            return {
              ...prev,
              currentStep: 1,
              selectedProducts: nextSelected,
            };
          });

          setImportBanner({
            kind: 'success',
            message:
              rejected.length > 0
                ? 'برخی از محصولات به درخواست شما اضافه شدند، اما دریافت یکی از اقلام با خطا مواجه شد.'
                : 'محصول انتخاب‌شده از فروشگاه خرید آی‌تی به درخواست شما اضافه شد.',
          });
        } else {
          const firstReason = rejected[0]?.reason;
          const errorMessage =
            firstReason instanceof CatalogFetchError
              ? firstReason.message
              : 'امکان دریافت محصول انتخاب‌شده از فروشگاه خرید آی‌تی وجود ندارد.';
          setImportBanner({ kind: 'error', message: errorMessage });
        }

        window.history.replaceState({}, '', cleanUrl);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setImportBanner({
          kind: 'error',
          message: 'خطا در دریافت اطلاعات محصول از فروشگاه خرید آی‌تی. می‌توانید محصول را به‌صورت دستی از کاتالوگ انتخاب کنید.',
        });
        window.history.replaceState({}, '', cleanUrl);
      });

    return () => controller.abort();
  }, []);

  const goToStep = (step: number) => {
    setDraft((prev) => ({ ...prev, currentStep: step }));
    setMaxVisitedStep((prevMax) => Math.max(prevMax, step));
    workspaceRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleStartRequest = () => {
    workspaceRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSelectCustomerType = (type: CustomerType) => {
    setDraft((prev) => ({ ...prev, customerType: type }));
  };

  const handleAddProduct = (product: ProductItem) => {
    setDraft((prev) => ({
      ...prev,
      selectedProducts: addOrIncrementProduct(prev.selectedProducts, product),
    }));
  };

  const handleUpdateQuantity = (productId: number, delta: number) => {
    setDraft((prev) => ({
      ...prev,
      selectedProducts: updateProductQuantity(prev.selectedProducts, productId, delta),
    }));
  };

  const handleRemoveProduct = (productId: number) => {
    setDraft((prev) => ({
      ...prev,
      selectedProducts: removeSelectedProduct(prev.selectedProducts, productId),
    }));
  };

  const handleResetAll = () => {
    try {
      window.localStorage.removeItem(APP_CONFIG.STORAGE_KEY);
    } catch {
      // Ignore
    }
    const fresh = createFreshDraft();
    setDraft(fresh);
    setMaxVisitedStep(1);
    workspaceRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const shamsiDateFormatted = useMemo(() => {
    const d = draft.createdAtIso ? new Date(draft.createdAtIso) : new Date();
    return formatShamsiDate(Number.isNaN(d.getTime()) ? new Date() : d).full;
  }, [draft.createdAtIso]);

  const activeCustomerType: CustomerType = draft.customerType ?? 'b2b';

  const requestPayload: RequestPayload = useMemo(
    () => ({
      requestNumber: draft.requestNumber,
      shamsiDate: shamsiDateFormatted,
      customerType: activeCustomerType,
      selectedProducts: draft.selectedProducts,
      projectInfo: draft.projectInfo,
      b2bInfo: draft.b2bInfo,
      b2pInfo: draft.b2pInfo,
    }),
    [draft, shamsiDateFormatted, activeCustomerType],
  );

  // Guard step transitions so invalid/empty steps cannot be jumped past
  const handleStepSelect = (stepId: number) => {
    if (stepId >= 2 && !draft.customerType) return;
    if (stepId >= 3 && draft.selectedProducts.length === 0) return;
    goToStep(stepId);
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <Navbar />
      <Hero onStartRequest={handleStartRequest} />

      <main
        id="proforma-workspace"
        ref={workspaceRef}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 pb-24 sm:px-6 sm:py-10 lg:pb-12"
      >
        <Stepper
          currentStep={draft.currentStep}
          maxVisitedStep={maxVisitedStep}
          onStepSelect={handleStepSelect}
        />

        {importBanner && (
          <div
            role={importBanner.kind === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className={`mb-6 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-base ${
              importBanner.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : importBanner.kind === 'error'
                  ? 'border-red-200 bg-red-50 text-red-900'
                  : 'border-[#005A8D]/25 bg-[#005A8D]/5 text-[#005A8D]'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {importBanner.kind === 'loading' && (
                <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
              )}
              {importBanner.kind === 'success' && (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
              )}
              {importBanner.kind === 'error' && (
                <AlertTriangle className="h-5 w-5 shrink-0 text-red-600" aria-hidden="true" />
              )}
              <span className="font-medium">{importBanner.message}</span>
            </div>

            {importBanner.kind !== 'loading' && (
              <button
                type="button"
                onClick={() => setImportBanner(null)}
                aria-label="بستن پیام"
                className="cursor-pointer rounded-lg p-1 opacity-70 transition-opacity hover:opacity-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {draft.currentStep === 1 && (
          <div
            className={
              draft.selectedProducts.length > 0
                ? 'grid items-start gap-6 lg:grid-cols-12'
                : undefined
            }
          >
            <div className={draft.selectedProducts.length > 0 ? 'lg:col-span-8' : undefined}>
              <CustomerTypeSelector
                customerType={draft.customerType}
                onSelect={handleSelectCustomerType}
                onContinue={() => {
                  if (draft.customerType) goToStep(2);
                }}
              />
            </div>

            {draft.selectedProducts.length > 0 && (
              <div className="lg:col-span-4">
                <SelectedProducts
                  items={draft.selectedProducts}
                  onUpdateQuantity={handleUpdateQuantity}
                  onRemove={handleRemoveProduct}
                  secondaryActionLabel="افزودن تجهیزات بیشتر"
                  onSecondaryAction={() => {
                    if (draft.customerType) goToStep(2);
                  }}
                  continueLabel="ادامه به اطلاعات پروژه"
                  continueDisabled={!draft.customerType}
                  continueHint={
                    !draft.customerType
                      ? 'برای ادامه، ابتدا نوع مشتری (سازمانی یا شخصی) را انتخاب کنید.'
                      : undefined
                  }
                  onContinue={() => {
                    if (draft.customerType) goToStep(3);
                  }}
                />
              </div>
            )}
          </div>
        )}

        {draft.currentStep === 2 && (
          <ProductCatalog
            selectedProducts={draft.selectedProducts}
            onAddProduct={handleAddProduct}
            onUpdateQuantity={handleUpdateQuantity}
            onRemoveProduct={handleRemoveProduct}
            onBack={() => goToStep(1)}
            onContinue={() => {
              if (draft.selectedProducts.length > 0) goToStep(3);
            }}
          />
        )}

        {draft.currentStep === 3 && (
          <ProjectInformation
            projectInfo={draft.projectInfo}
            onChange={(projectInfo) => setDraft((prev) => ({ ...prev, projectInfo }))}
            onBack={() => goToStep(2)}
            onContinue={() => goToStep(4)}
          />
        )}

        {draft.currentStep === 4 && (
          <CustomerForm
            customerType={activeCustomerType}
            b2bInfo={draft.b2bInfo}
            b2pInfo={draft.b2pInfo}
            projectTitle={draft.projectInfo.projectTitle}
            onProjectTitleChange={(projectTitle) =>
              setDraft((prev) => ({
                ...prev,
                projectInfo: { ...prev.projectInfo, projectTitle },
              }))
            }
            onChangeCustomerType={(customerType) =>
              setDraft((prev) => ({ ...prev, customerType }))
            }
            onChangeB2B={(b2bInfo) => setDraft((prev) => ({ ...prev, b2bInfo }))}
            onChangeB2P={(b2pInfo) => setDraft((prev) => ({ ...prev, b2pInfo }))}
            onBack={() => goToStep(3)}
            onContinue={() => goToStep(5)}
          />
        )}

        {draft.currentStep === 5 && (
          <RequestSummary
            payload={requestPayload}
            onEditStep={(step) => goToStep(step)}
            onConfirm={() => goToStep(6)}
          />
        )}

        {draft.currentStep === 6 && (
          <FinalActions
            payload={requestPayload}
            onBack={() => goToStep(5)}
            onResetAll={handleResetAll}
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 text-center text-sm text-slate-500">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>سامانه مستقل درخواست پیش‌فاکتور خرید آی‌تی</span>
            <a
              href={APP_CONFIG.MAIN_SITE_URL}
              className="font-medium text-[#005A8D] hover:underline"
            >
              فروشگاه تجهیزات شبکه و سرور خرید آی‌تی (kharidit.com)
            </a>
          </div>
          <p className="mt-4 border-t border-slate-100 pt-3 text-center text-xs text-slate-400">
            طراحی و توسعه توسط{' '}
            <a
              href="https://hoseinshooshiportfolio.vercel.app/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[#005A8D] transition-colors hover:underline"
            >
              حسین شوشی
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
}
