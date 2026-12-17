(() => {
  const monthNames = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const shortMonthNames = monthNames.map(name => name.slice(0, 3));
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
  // Forma de pagamento como na planilha de vendas (igual a api/_lib/sales.js): tudo em maiúsculas,
  // "Á RECEBER" com acento agudo. Escritas antigas ("Pix", "A receber", "a_receber"…) viram a mesma,
  // para filtros e totais não se dividirem.
  const SALE_PAYMENTS = { dinheiro: 'DINHEIRO', pix: 'PIX', cartao: 'CARTÃO', a_receber: 'Á RECEBER', boleto: 'BOLETO' };
  const SALE_PAYMENT_KEYS = { DINHEIRO: 'dinheiro', PIX: 'pix', CARTAO: 'cartao', ARECEBER: 'a_receber', BOLETO: 'boleto' };
  function salePaymentText(value) {
    const key = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z]/g, '');
    const code = SALE_PAYMENT_KEYS[key];
    return code ? SALE_PAYMENTS[code] : String(value || '').trim().toLocaleUpperCase('pt-BR');
  }
  // Grupo para filtros e totais (a planilha não muda): as cinco formas, OUTROS ou '' (sem forma).
  // Débito e crédito são CARTÃO; "BOLETO - PARIS 6" é BOLETO; erros de digitação vão para a forma certa;
  // combinações ("DINHEIRO/PIX") e casos como "PAGO" ficam em OUTROS, com o texto original na tabela.
  const SALE_PAYMENT_ALIASES = {
    DEBITO: 'CARTÃO', CREDITO: 'CARTÃO', CARTAODEDEBITO: 'CARTÃO', CARTAODECREDITO: 'CARTÃO', CARTAOCREDITO: 'CARTÃO', CARTAODEBITO: 'CARTÃO',
    PIZ: 'PIX', PIS: 'PIX', PIXX: 'PIX',
    DINHIERO: 'DINHEIRO', DINHERO: 'DINHEIRO', DIHEIRO: 'DINHEIRO', DINEHIRO: 'DINHEIRO'
  };
  function salePaymentGroup(value) {
    const text = salePaymentText(value);
    if (!text) return '';
    if (Object.values(SALE_PAYMENTS).includes(text)) return text;
    const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/[\/\\]/.test(plain)) return 'OUTROS';
    const key = plain.replace(/[^A-Z]/g, '');
    if (SALE_PAYMENT_ALIASES[key]) return SALE_PAYMENT_ALIASES[key];
    if (key.startsWith('BOLETO')) return 'BOLETO';
    return 'OUTROS';
  }
  const paymentScheduleOptions = [
    { value: 'monthly', label: 'Pagamento mensal' },
    { value: 'advance-20-5', label: 'Adiantamento quinzenal' }
  ];
  const permissionAreas = [
    { key: 'finance', label: 'Financeiro (despesas e vendas)' },
    { key: 'invoice', label: 'Notas Fiscais' },
    { key: 'people', label: 'Gestão de pessoas' },
    { key: 'suppliers', label: 'Gestão de fornecedores' }
  ];
  const supabaseClient = window.supabase && window.APP_CONFIG
    ? window.supabase.createClient(window.APP_CONFIG.supabaseUrl, window.APP_CONFIG.supabaseAnonKey, {
      auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true }
    })
    : null;
  const dashboardFileBucket = 'dashboard-files';
  const dashboardVersions = { finance: 0, people: 0, suppliers: 0, invoice: 0 };
  let userAccounts = [];
  let currentUser = null;
  let pendingProfilePhotoUrl = null;
  let pendingProfilePhotoFile = null;
  const xlsxReady = new Promise(resolve => {
    const library = document.getElementById('xlsxLibrary');
    if (window.XLSX) {
      resolve(true);
      return;
    }
    library.addEventListener('load', () => resolve(true), { once: true });
    library.addEventListener('error', () => resolve(false), { once: true });
  });
  const elements = {
    upload: document.getElementById('uploadButton'),
    uploadLabel: document.getElementById('uploadLabel'),
    home: document.getElementById('homeButton'),
    accountButton: document.getElementById('accountButton'),
    brandHome: document.getElementById('brandHomeButton'),
    topbarTrail: document.getElementById('topbarTrail'),
    profileMenu: document.getElementById('profileMenu'),
    profileMenuAccount: document.getElementById('profileMenuAccount'),
    profileMenuUsers: document.getElementById('profileMenuUsers'),
    profileMenuSettings: document.getElementById('profileMenuSettings'),
    profileMenuInitial: document.getElementById('profileMenuInitial'),
    profileMenuName: document.getElementById('profileMenuName'),
    profileMenuEmail: document.getElementById('profileMenuEmail'),
    sidebarProfileInitial: document.getElementById('sidebarProfileInitial'),
    sidebarProfilePhoto: document.getElementById('sidebarProfilePhoto'),
    sidebarProfileName: document.getElementById('sidebarProfileName'),
    sidebarProfileMeta: document.getElementById('sidebarProfileMeta'),
    sidebarProfileHint: document.getElementById('sidebarProfileHint'),
    accountPage: document.getElementById('accountPage'),
    accountDetailsTab: document.getElementById('accountDetailsTab'),
    accountUsersTab: document.getElementById('accountUsersTab'),
    accountSettingsTab: document.getElementById('accountSettingsTab'),
    accountSettingsPage: document.getElementById('accountSettingsPage'),
    accountDetailsPage: document.getElementById('accountDetailsPage'),
    accountUsersPage: document.getElementById('accountUsersPage'),
    accountLoginValue: document.getElementById('accountLoginValue'),
    accountProfileForm: document.getElementById('accountProfileForm'),
    accountFullName: document.getElementById('accountFullName'),
    accountEmailValue: document.getElementById('accountEmailValue'),
    accountBirthDate: document.getElementById('accountBirthDate'),
    accountPhotoInput: document.getElementById('accountPhotoInput'),
    accountPhotoPreview: document.getElementById('accountPhotoPreview'),
    accountPhotoFallback: document.getElementById('accountPhotoFallback'),
    accountProfileStatus: document.getElementById('accountProfileStatus'),
    accountUsersList: document.getElementById('accountUsersList'),
    duplicateUserForm: document.getElementById('duplicateUserForm'),
    duplicateEmail: document.getElementById('duplicateEmail'),
    duplicateUsername: document.getElementById('duplicateUsername'),
    duplicateAccessFinance: document.getElementById('duplicateAccessFinance'),
    duplicateAccessInvoice: document.getElementById('duplicateAccessInvoice'),
    duplicateAccessPeople: document.getElementById('duplicateAccessPeople'),
    duplicateAccessSuppliers: document.getElementById('duplicateAccessSuppliers'),
    duplicateUserStatus: document.getElementById('duplicateUserStatus'),
    currentUserGreeting: document.getElementById('currentUserGreeting'),
    homeAccessMessage: document.getElementById('homeAccessMessage'),
    birthdaySection: document.getElementById('birthdaySection'),
    birthdayList: document.getElementById('birthdayList'),
    birthdayCelebration: document.getElementById('birthdayCelebration'),
    birthdayCelebrationMessage: document.getElementById('birthdayCelebrationMessage'),
    homeFinance: document.getElementById('homeFinanceButton'),
    homeInvoice: document.getElementById('homeInvoiceButton'),
    homePeople: document.getElementById('homePeopleButton'),
    peopleTimesheet: document.getElementById('peopleTimesheetButton'),
    homeSuppliers: document.getElementById('homeSuppliersButton'),
    peopleAppAccess: document.getElementById('peopleAppAccessButton'),
    appAccessPage: document.getElementById('appAccessPage'),
    sidebarAppAccess: document.getElementById('sidebarAppAccess'),
    profileMenuAudit: document.getElementById('profileMenuAudit'),
    profileMenuSheetQueue: document.getElementById('profileMenuSheetQueue'),
    supplierContracts: document.getElementById('supplierContractsButton'),
    homeSales: document.getElementById('homeSalesButton'),
    homePurchases: document.getElementById('homePurchasesButton'),
    sidebarShell: document.getElementById('sidebarShell'),
    sidebarToggle: document.getElementById('sidebarToggle'),
    sidebarRailToggle: document.getElementById('sidebarRailToggle'),
    sidebarHome: document.getElementById('sidebarHome'),
    sidebarFinanceGroup: document.getElementById('sidebarFinanceGroup'),
    sidebarFinanceiro: document.getElementById('sidebarFinanceiro'),
    sidebarCompras: document.getElementById('sidebarCompras'),
    sidebarVendas: document.getElementById('sidebarVendas'),
    sidebarNotasFiscais: document.getElementById('sidebarNotasFiscais'),
    sidebarPeopleGroup: document.getElementById('sidebarPeopleGroup'),
    sidebarGestaoPessoas: document.getElementById('sidebarGestaoPessoas'),
    sidebarPonto: document.getElementById('sidebarPonto'),
    sidebarSupplierGroup: document.getElementById('sidebarSupplierGroup'),
    sidebarSupplierContracts: document.getElementById('sidebarSupplierContracts'),
    sidebarContratos: document.getElementById('sidebarContratos'),
    invoicePage: document.getElementById('invoicePage'),
    invoiceIssuedTab: document.getElementById('invoiceIssuedTab'),
    invoiceLaunchedTab: document.getElementById('invoiceLaunchedTab'),
    invoiceControlTab: document.getElementById('invoiceControlTab'),
    invoiceIssuedPage: document.getElementById('invoiceIssuedPage'),
    invoiceLaunchedPage: document.getElementById('invoiceLaunchedPage'),
    invoiceControlPage: document.getElementById('invoiceControlPage'),
    peoplePage: document.getElementById('peoplePage'),
    supplierPage: document.getElementById('supplierPage'),
    timesheetPage: document.getElementById('timesheetPage'),
    timesheetActions: document.getElementById('timesheetActions'),
    payrollPage: document.getElementById('payrollPage'),
    peoplePayroll: document.getElementById('peoplePayrollButton'),
    sidebarPayroll: document.getElementById('sidebarPayroll'),
    payrollMonth: document.getElementById('payrollMonth'),
    payrollEmpty: document.getElementById('payrollEmpty'),
    payrollPanel: document.getElementById('payrollPanel'),
    payrollMonthLabel: document.getElementById('payrollMonthLabel'),
    payrollRows: document.getElementById('payrollRows'),
    payrollTotal: document.getElementById('payrollTotal'),
    payrollMessage: document.getElementById('payrollMessage'),
    payrollScheduleMessage: document.getElementById('payrollScheduleMessage'),
    timesheetMonth: document.getElementById('timesheetMonth'),
    timesheetEmployee: document.getElementById('timesheetEmployee'),
    timesheetEmpty: document.getElementById('timesheetEmpty'),
    timesheetSheet: document.getElementById('timesheetSheet'),
    timesheetEmployeeHeading: document.getElementById('timesheetEmployeeHeading'),
    timesheetEmployeeName: document.getElementById('timesheetEmployeeName'),
    timesheetEmployeeRole: document.getElementById('timesheetEmployeeRole'),
    timesheetMonthLabel: document.getElementById('timesheetMonthLabel'),
    timesheetRows: document.getElementById('timesheetRows'),
    timesheetPresentCount: document.getElementById('timesheetPresentCount'),
    timesheetAbsentCount: document.getElementById('timesheetAbsentCount'),
    timesheetTotalDays: document.getElementById('timesheetTotalDays'),
    printTimesheet: document.getElementById('printTimesheetButton'),
    openTimesheetAttachment: document.getElementById('openTimesheetAttachmentButton'),
    timesheetAttachmentInput: document.getElementById('timesheetAttachmentInput'),
    timesheetAttachmentStatus: document.getElementById('timesheetAttachmentStatus'),
    timesheetMessage: document.getElementById('timesheetMessage'),
    saveTimesheet: document.getElementById('saveTimesheetButton'),
    contractsPage: document.getElementById('contractsPage'),
    contractsHeading: document.getElementById('contractsHeading'),
    contractsDescription: document.getElementById('contractsDescription'),
    supplierContractsTab: document.getElementById('supplierContractsTab'),
    collaboratorContractsPanel: document.getElementById('collaboratorContractsPanel'),
    supplierContractsPanel: document.getElementById('supplierContractsPanel'),
    collaboratorContractList: document.getElementById('collaboratorContractList'),
    supplierContractList: document.getElementById('supplierContractList'),
    collaboratorContractCount: document.getElementById('collaboratorContractCount'),
    supplierContractCount: document.getElementById('supplierContractCount'),
    collaboratorContractsHeading: document.getElementById('collaboratorContractsHeading'),
    supplierContractsHeading: document.getElementById('supplierContractsHeading'),
    addCollaboratorContract: document.getElementById('addCollaboratorContractButton'),
    addSupplierContract: document.getElementById('addSupplierContractButton'),
    collaboratorContractFormSlot: document.getElementById('collaboratorContractFormSlot'),
    supplierContractFormSlot: document.getElementById('supplierContractFormSlot'),
    contractActionStatus: document.getElementById('contractActionStatus'),
    contractFormCard: document.getElementById('contractFormCard'),
    contractForm: document.getElementById('contractForm'),
    contractFormHeading: document.getElementById('contractFormHeading'),
    contractFormDescription: document.getElementById('contractFormDescription'),
    saveContractButton: document.getElementById('saveContractButton'),
    contractPartyTab: document.getElementById('contractPartyTab'),
    contractNature: document.getElementById('contractNature'),
    contractStatus: document.getElementById('contractStatus'),
    contractStartDate: document.getElementById('contractStartDate'),
    contractEndDate: document.getElementById('contractEndDate'),
    contractAmount: document.getElementById('contractAmount'),
    contractAmountLabel: document.getElementById('contractAmountLabel'),
    contractCompensationField: document.getElementById('contractCompensationField'),
    contractCompensationType: document.getElementById('contractCompensationType'),
    contractPaymentScheduleField: document.getElementById('contractPaymentScheduleField'),
    contractPaymentSchedule: document.getElementById('contractPaymentSchedule'),
    contractAdvancePercentField: document.getElementById('contractAdvancePercentField'),
    contractAdvancePercent: document.getElementById('contractAdvancePercent'),
    contractWorkload: document.getElementById('contractWorkload'),
    workloadField: document.getElementById('workloadField'),
    contractPaymentFrequency: document.getElementById('contractPaymentFrequency'),
    paymentFrequencyField: document.getElementById('paymentFrequencyField'),
    contractNotes: document.getElementById('contractNotes'),
    collaboratorFields: document.getElementById('collaboratorFields'),
    collaboratorPerson: document.getElementById('collaboratorPerson'),
    sidebarPersons: document.getElementById('sidebarPersons'),
    peoplePersons: document.getElementById('peoplePersonsButton'),
    personsPage: document.getElementById('personsPage'),
    supplierFields: document.getElementById('supplierFields'),
    contractFiles: document.getElementById('contractFiles'),
    contractFileList: document.getElementById('contractFileList'),
    contractFormStatus: document.getElementById('contractFormStatus'),
    cancelContractButton: document.getElementById('cancelContractButton'),
    terminateContractDialog: document.getElementById('terminateContractDialog'),
    terminateContractDescription: document.getElementById('terminateContractDescription'),
    terminationForm: document.getElementById('terminationForm'),
    terminationReason: document.getElementById('terminationReason'),
    terminationFiles: document.getElementById('terminationFiles'),
    terminationFileList: document.getElementById('terminationFileList'),
    terminationFormStatus: document.getElementById('terminationFormStatus'),
    cancelTerminationButton: document.getElementById('cancelTerminationButton'),
    logout: document.getElementById('logoutButton'),
    input: document.getElementById('fileInput'),
    status: document.getElementById('status'),
    year: document.getElementById('yearFilter'),
    month: document.getElementById('monthFilter'),
    category: document.getElementById('categoryFilter'),
    paymentFilter: document.getElementById('paymentFilter'),
    paymentFilterField: document.getElementById('paymentFilterField'),
    search: document.getElementById('searchInput'),
    rows: document.getElementById('entriesBody'),
    count: document.getElementById('entriesCount'),
    period: document.getElementById('periodLabel'),
    overlay: document.getElementById('dropOverlay'),
    weekdayPanel: document.getElementById('salesWeekdayPanel'),
    weekdayChart: document.getElementById('weekdayChart'),
    chartGrid: document.querySelector('.chart-grid'),
    categoryPanel: document.getElementById('categoryPanel'),
    pageSizeControl: document.getElementById('pageSizeControl'),
    pageSize: document.getElementById('pageSize'),
    pagination: document.getElementById('entriesPagination'),
    previousPage: document.getElementById('previousEntriesPage'),
    pageStatus: document.getElementById('entriesPageStatus'),
    nextPage: document.getElementById('nextEntriesPage')
  };
  const datasets = { expenses: [], sales: [] };
  // Despesas: categorias (lista única, também usada nas notas de entrada) e ajustes das despesas que vêm
  // de outro lugar (avisos pagos e parcelas de notas de entrada), guardados por id.
  const DEFAULT_EXPENSE_CATEGORIES = ['Contas', 'Alimentação', 'Compras', 'Transporte', 'Assinaturas', 'Embalagens', 'Matéria-prima',
    'Manutenção', 'Combustível', 'Aluguel', 'Salários/pagamentos', 'Impostos', 'Outros'];
  // "Salários" (lançamentos antigos/manuais) e "Salários/pagamentos" (folha) são a mesma categoria.
  // A regra das despesas (categoria, derivadas de contas e notas) é a mesma do servidor: expenses-core.js.
  const PAYROLL_EXPENSE_CATEGORY = ExpensesCore.PAYROLL_CATEGORY;
  const canonicalExpenseCategory = ExpensesCore.canonicalCategory;
  function canonicalExpenseCategories(list) {
    return [...new Set(list.map(canonicalExpenseCategory))];
  }
  let expenseCategories = [...DEFAULT_EXPENSE_CATEGORIES];
  let expenseOverrides = {};
  // Destino do custo de cada categoria no Lucro mensal: { categoria: { to: 'general' | 'shared' | 'product:<chave>', split?: { chave: % } } }.
  // Categoria sem regra aqui usa o padrão (matéria-prima, embalagem e energia são rateadas; o resto é despesa geral).
  let categoryAllocations = {};
  // Meta de margem do Lucro mensal (fração, ex.: 0,15 = 15%); uma só para todos os meses. null = sem meta.
  let marginTarget = null;
  // Conta paga (id do aviso) → id da despesa lançada que representa o mesmo pagamento. Valor '' = "não é duplicada".
  // A lançada fica no Lucro e a conta derivada some (ver derivedExpenses).
  let billLinks = {};
  let expenseParcels = [];
  let expenseLinkedBills = new Set();
  let expenseParcelsError = '';
  const contractRecords = {
    collaborators: [],
    suppliers: []
  };
  const contractDrafts = { collaborators: null, suppliers: null };
  const contractViewFilters = { collaborators: 'active', suppliers: 'active' };
  const monthlyTimesheets = new Map();
  let activeContractCategory = null;
  let selectedContractFiles = [];
  let contractBeingEdited = null;
  let contractToTerminate = null;
  let selectedTerminationFiles = [];
  let activeModule = 'expenses';
  let currentSection = 'main';
  // Atualização automática da tela Fila da planilha (declarada aqui para setSidebarSelection poder pará-la a qualquer hora).
  let sheetQueueRefreshTimer = null;
  // Vendas: tudo vem de public.sales (vendas do app + lotes de planilhas anexadas).
  let salesView = 'summary';
  let salesSources = [];
  let salesRepeated = 0;
  const appSheet = { entries: [], loaded: false, request: 0, name: 'App de vendas', url: '' };
  let currentPage = 1;
  const weekdayNames = [
    { index: 1, name: 'Segunda-feira' },
    { index: 2, name: 'Terça-feira' },
    { index: 3, name: 'Quarta-feira' },
    { index: 4, name: 'Quinta-feira' },
    { index: 5, name: 'Sexta-feira' },
    { index: 6, name: 'Sábado' },
    { index: 0, name: 'Domingo' }
  ];
  const loginPage = document.getElementById('loginPage');
  const dashboardApp = document.getElementById('dashboardApp');
  const homePage = document.getElementById('homePage');
  const financePage = document.getElementById('financePage');
  const moduleView = document.getElementById('moduleView');
  const loginError = document.getElementById('loginError');
  const googleLoginButton = document.getElementById('googleLoginButton');

  function getFileName(item) {
    return item && (item.file && item.file.name || item.name) || 'Arquivo';
  }

  function serializeDateOnly(date) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

  function restoreDashboardDate(value) {
    const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? parseDate(value)
      : new Date(value);
    if (!date || Number.isNaN(date.getTime())) {
      throw new Error('A base contém uma data inválida. Revise os dados importados.');
    }
    return date;
  }

  function serializeFile(item) {
    if (!item || !item.path) return null;
    return { name: getFileName(item), path: item.path };
  }

  function serializeContract(contract) {
    const result = {
      ...contract,
      files: (contract.files || []).map(serializeFile).filter(Boolean)
    };
    if (contract.termination) {
      result.termination = {
        ...contract.termination,
        files: (contract.termination.files || []).map(serializeFile).filter(Boolean)
      };
    }
    return result;
  }

  // Nomes que mexeriam no protótipo do objeto não podem ser categoria.
  const isSafeAllocationKey = name => typeof name === 'string' && !['__proto__', 'constructor', 'prototype'].includes(name);

  // Só destinos válidos e percentuais entre 0 e 100 entram; o que vier estragado do banco é ignorado.
  function restoreCategoryAllocations(saved) {
    const result = {};
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return result;
    Object.keys(saved).forEach(category => {
      if (!isSafeAllocationKey(category)) return;
      const rule = saved[category];
      if (!rule || typeof rule !== 'object' || !ProfitCalc.isDestination(rule.to)) return;
      const next = { to: rule.to };
      if (rule.to === ProfitCalc.SHARED && rule.split && typeof rule.split === 'object') {
        const split = {};
        Object.keys(rule.split).forEach(key => {
          const percent = Number(rule.split[key]);
          if (Number.isFinite(percent) && percent > 0 && percent <= 100) split[key] = percent;
        });
        if (Object.keys(split).length) next.split = split;
      }
      result[category] = next;
    });
    return result;
  }

  function buildDashboardPayload(area) {
    if (area === 'finance') {
      return {
        datasets: {
          expenses: datasets.expenses.map(serializeExpense),
          sales: []
        },
        expenseCategories,
        expenseOverrides,
        categoryAllocations,
        marginTarget,
        billLinks
      };
    }
    if (area === 'people') {
      return {
        contracts: contractRecords.collaborators.map(serializeContract),
        timesheets: Array.from(monthlyTimesheets, ([key, timesheet]) => [
          key,
          {
            attendance: timesheet.attendance,
            attachment: serializeFile(timesheet.attachment)
          }
        ])
      };
    }
    if (area === 'suppliers') {
      return { contracts: contractRecords.suppliers.map(serializeContract) };
    }
    return {};
  }

  async function signStoredFile(item) {
    if (!item || !item.path) return item;
    const { data, error } = await supabaseClient.storage
      .from(dashboardFileBucket)
      .createSignedUrl(item.path, 24 * 60 * 60);
    if (error) throw error;
    return {
      file: { name: getFileName(item) },
      name: getFileName(item),
      path: item.path,
      url: data.signedUrl
    };
  }

  async function hydrateContract(contract) {
    const files = await Promise.all((contract.files || []).map(signStoredFile));
    const termination = contract.termination
      ? {
          ...contract.termination,
          files: await Promise.all((contract.termination.files || []).map(signStoredFile))
        }
      : contract.termination;
    return { ...contract, files, termination };
  }

  async function uploadPrivateFile(area, item) {
    if (item.path) return item;
    if (!item.file) throw new Error('Selecione novamente o arquivo que precisa ser enviado.');
    const safeName = item.file.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-100) || 'arquivo';
    const path = `${area}/${currentUser.id}/${crypto.randomUUID()}-${safeName}`;
    const { error } = await supabaseClient.storage
      .from(dashboardFileBucket)
      .upload(path, item.file, { upsert: false, contentType: item.file.type || 'application/octet-stream' });
    if (error) throw error;
    item.path = path;
    item.name = item.file.name;
    return item;
  }

  async function deletePrivateFile(path) {
    const { error } = await supabaseClient.storage
      .from(dashboardFileBucket)
      .remove([path]);
    if (error) throw error;
  }

  async function loadDashboardArea(area) {
    const { data, error } = await supabaseClient
      .from('dashboard_states')
      .select('payload, version')
      .eq('area', area)
      .maybeSingle();
    if (error) throw error;
    dashboardVersions[area] = data ? data.version : 0;
    if (!data) return;

    if (area === 'finance') {
      const saved = data.payload.datasets || {};
      datasets.expenses = (saved.expenses || []).map(restoreExpense);
      expenseCategories = Array.isArray(data.payload.expenseCategories) && data.payload.expenseCategories.length
        ? canonicalExpenseCategories(data.payload.expenseCategories.filter(item => typeof item === 'string' && item.trim()))
        : [...DEFAULT_EXPENSE_CATEGORIES];
      expenseOverrides = data.payload.expenseOverrides && typeof data.payload.expenseOverrides === 'object' ? data.payload.expenseOverrides : {};
      categoryAllocations = restoreCategoryAllocations(data.payload.categoryAllocations);
      billLinks = data.payload.billLinks && typeof data.payload.billLinks === 'object' ? data.payload.billLinks : {};
      marginTarget = Number.isFinite(data.payload.marginTarget) && data.payload.marginTarget >= 0.001 && data.payload.marginTarget <= 0.999 ? data.payload.marginTarget : null;
      rebuildSales();
      return;
    }

    if (area === 'people') {
      contractRecords.collaborators = (await Promise.all((data.payload.contracts || []).map(hydrateContract))).map(attachParty);
      monthlyTimesheets.clear();
      for (const [key, timesheet] of data.payload.timesheets || []) {
        monthlyTimesheets.set(key, {
          attendance: timesheet.attendance || {},
          attachment: await signStoredFile(timesheet.attachment),
          pendingAttachmentRemovals: [],
          isSaved: true
        });
      }
      return;
    }

    if (area === 'suppliers') {
      contractRecords.suppliers = await Promise.all((data.payload.contracts || []).map(hydrateContract));
    }
  }

  async function loadDashboardData() {
    const areas = ['finance', 'people', 'suppliers'].filter(hasPermission);
    await Promise.all([...areas.map(loadDashboardArea), loadPeople()]);
    if (hasPermission('finance')) {
      await loadBills();
      loadExpenseParcels();
      loadExpenseBackupNotice();
    }
    renderContractRecords();
    if (hasPermission('people')) {
      renderTimesheetPage();
      renderPayrollPage();
    }
  }

  async function saveDashboardArea(area) {
    const { data, error } = await supabaseClient.rpc('save_dashboard_state', {
      requested_area: area,
      requested_payload: buildDashboardPayload(area),
      expected_version: dashboardVersions[area]
    });
    if (error) {
      if (error.code === '40001') {
        throw new Error('Outra pessoa atualizou esta área. Recarregue o painel antes de salvar novamente.');
      }
      throw error;
    }
    if (!Number.isInteger(data)) throw new Error('O servidor não confirmou a gravação dos dados.');
    dashboardVersions[area] = data;
  }

  async function loadAuthenticatedUser(authUser) {
    const { data: profile, error } = await supabaseClient
      .from('user_profiles')
      .select('user_id, email, username, is_admin, permissions, full_name, birth_date, profile_photo_path')
      .eq('user_id', authUser.id)
      .single();
    if (error) throw error;

    let profilePhotoUrl = '';
    if (profile.profile_photo_path) {
      const { data: photo, error: photoError } = await supabaseClient.storage
        .from(dashboardFileBucket)
        .createSignedUrl(profile.profile_photo_path, 24 * 60 * 60);
      if (photoError) throw photoError;
      profilePhotoUrl = photo.signedUrl;
    }
    currentUser = {
      id: profile.user_id,
      email: authUser.email,
      username: profile.username,
      fullName: profile.full_name || '',
      birthDate: profile.birth_date || '',
      profilePhotoPath: profile.profile_photo_path || '',
      profilePhotoUrl,
      isAdmin: profile.is_admin,
      permissions: profile.permissions || {}
    };

    await loadDashboardData();
    loginError.textContent = '';
    loginPage.hidden = true;
    dashboardApp.hidden = false;
    applyUserAccess();
    showHome();
    // Os outros scripts (notas fiscais, controle) precisam estar ouvindo antes de abrir a tela do endereço.
    if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    window.GeloRouter.start({ currentKey: currentRouteKey, open: openRoute, filters: routeFilters, overlays: routeOverlays });
  }

  async function adminUserRequest(method, payload) {
    if (!supabaseClient) throw new Error('O Supabase ainda não foi configurado.');
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) throw new Error('Sua sessão expirou. Entre novamente.');

    const response = await fetch('/api/admin-users', {
      method,
      headers: {
        Authorization: `Bearer ${sessionData.session.access_token}`,
        'Content-Type': 'application/json'
      },
      body: payload ? JSON.stringify(payload) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      result = {};
    }
    if (response.status === 401) {
      await endSession('Sua sessão expirou. Entre novamente.');
      throw new Error('Sua sessão expirou. Entre novamente.');
    }
    if (!response.ok) throw new Error(result.error || 'Não foi possível gerenciar o usuário.');
    return result;
  }

  // Lê as declarações do token de acesso (já validado pelo Supabase) para saber como a sessão foi criada.
  function readAccessTokenClaims(session) {
    try {
      const payload = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = payload.padEnd(payload.length + (4 - payload.length % 4) % 4, '=');
      return JSON.parse(decodeURIComponent(Array.from(atob(padded), char =>
        `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')));
    } catch {
      return null;
    }
  }

  // Só aceita sessões criadas pelo login com Google (OAuth). O banco aplica a mesma regra nas políticas RLS.
  function isGoogleSession(session) {
    const claims = session && readAccessTokenClaims(session);
    if (!claims || !Array.isArray(claims.amr)) return false;
    const usedOAuth = claims.amr.some(entry => entry && entry.method === 'oauth');
    const providers = claims.app_metadata && Array.isArray(claims.app_metadata.providers)
      ? claims.app_metadata.providers
      : [];
    return usedOAuth && providers.includes('google');
  }

  // Encerra a sessão e recarrega a página para apagar da memória todos os dados carregados.
  async function endSession(message) {
    try {
      if (supabaseClient) await supabaseClient.auth.signOut();
    } catch {
      // A sessão local é descartada mesmo se o servidor não responder.
    }
    if (message) sessionStorage.setItem('loginMessage', message);
    window.GeloRouter.signedOut();
    window.location.replace(window.GeloRouter.loginPath);
  }

  const idleTimeoutMs = 30 * 60 * 1000;
  let idleTimer = null;
  function resetIdleTimer() {
    if (!currentUser) return;
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      void endSession('Sua sessão foi encerrada após 30 minutos sem atividade.');
    }, idleTimeoutMs);
  }
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(eventName => {
    window.addEventListener(eventName, resetIdleTimer, { passive: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resetIdleTimer();
  });

  function readOAuthCallbackError() {
    const query = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const hasError = query.has('error') || hash.has('error');
    const hasAuthParams = hasError || query.has('code') || hash.has('access_token');
    if (hasAuthParams) {
      // Remove códigos/tokens/erros de OAuth da barra de endereço e do histórico.
      window.history.replaceState(null, '', window.location.pathname);
    }
    return hasError;
  }

  // Avisa o servidor para registrar a entrada (ou a recusa) no histórico. Falhar aqui nunca impede o login.
  async function reportPanelAccess(session) {
    try {
      await fetch('/api/panel-login', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: true,
        signal: AbortSignal.timeout(4000)
      });
    } catch (error) {
      console.warn('Entrada não registrada no histórico:', error && error.message);
    }
  }

  async function initializeAuthentication() {
    const pendingMessage = sessionStorage.getItem('loginMessage');
    if (pendingMessage) {
      sessionStorage.removeItem('loginMessage');
      loginError.textContent = pendingMessage;
    }
    if (!supabaseClient) {
      loginError.textContent = 'O login ainda não está configurado no servidor.';
      googleLoginButton.disabled = true;
      window.GeloRouter.toLogin();
      return;
    }
    // getSession aguarda a troca do código PKCE do retorno do Google, se houver.
    const { data, error } = await supabaseClient.auth.getSession();
    const oauthFailed = readOAuthCallbackError();
    if (oauthFailed && !data.session) {
      loginError.textContent = 'Esta conta Google não tem acesso ao painel. Peça ao administrador para liberar o seu e-mail.';
      window.GeloRouter.toLogin();
      return;
    }
    if (error) {
      loginError.textContent = 'Não foi possível verificar a sessão. Atualize a página e tente novamente.';
      window.GeloRouter.toLogin();
      return;
    }
    if (!data.session) {
      window.GeloRouter.toLogin();
      return;
    }
    if (!isGoogleSession(data.session)) {
      await reportPanelAccess(data.session);
      await endSession('Entre com a sua conta Google.');
      return;
    }
    try {
      await loadAuthenticatedUser(data.session.user);
      resetIdleTimer();
      void reportPanelAccess(data.session);
    } catch (loadError) {
      console.error('Falha ao carregar a conta:', loadError);
      // PGRST116: a conta não tem perfil. Outras falhas (rede, banco) não são uma recusa.
      if (loadError && loadError.code === 'PGRST116') await reportPanelAccess(data.session);
      await endSession('Não foi possível carregar sua conta. Se o problema continuar, fale com o administrador.');
    }
  }

  if (supabaseClient) {
    supabaseClient.auth.onAuthStateChange(event => {
      // Saída em outra aba ou expiração definitiva da sessão: limpa esta aba também.
      if (event === 'SIGNED_OUT' && currentUser) {
        currentUser = null;
        window.GeloRouter.signedOut();
        window.location.replace(window.GeloRouter.loginPath);
      }
    });
  }

  function hasPermission(area) {
    return Boolean(currentUser && (currentUser.isAdmin || currentUser.permissions[area]));
  }

  function applyUserAccess() {
    const canFinance = hasPermission('finance');
    const canInvoice = hasPermission('invoice');
    const canPeople = hasPermission('people');
    const canSuppliers = hasPermission('suppliers');
    const registeredFirstName = currentUser && currentUser.fullName ? currentUser.fullName.trim().split(/\s+/)[0] : '';
    elements.currentUserGreeting.textContent = registeredFirstName || (currentUser ? currentUser.username : 'usuário');
    const username = currentUser ? currentUser.username : 'Usuário';
    const profileRole = currentUser && currentUser.isAdmin ? 'Administrador' : 'Usuário do painel';
    const profilePhotoUrl = currentUser && currentUser.profilePhotoUrl;
    elements.sidebarProfileInitial.textContent = username.trim().charAt(0).toLocaleUpperCase('pt-BR') || 'U';
    elements.sidebarProfileInitial.hidden = Boolean(profilePhotoUrl);
    elements.sidebarProfilePhoto.hidden = !profilePhotoUrl;
    if (profilePhotoUrl) elements.sidebarProfilePhoto.src = profilePhotoUrl;
    else elements.sidebarProfilePhoto.removeAttribute('src');
    elements.sidebarProfileName.textContent = username;
    elements.sidebarProfileMeta.textContent = profileRole;
    elements.sidebarProfileHint.textContent = `${username} · ${profileRole}`;
    elements.accountButton.setAttribute('aria-label', `Menu da conta de ${username}`);
    elements.profileMenuInitial.textContent = elements.sidebarProfileInitial.textContent;
    elements.profileMenuName.textContent = username;
    elements.profileMenuEmail.textContent = currentUser && currentUser.email ? currentUser.email : '';
    elements.profileMenuUsers.hidden = !currentUser || !currentUser.isAdmin;
    elements.profileMenuAudit.hidden = !(currentUser && currentUser.isAdmin);
    elements.profileMenuSheetQueue.hidden = !(currentUser && currentUser.isAdmin);
    elements.profileMenuSettings.hidden = visibleSettingsSections().length === 0;
    elements.homeFinance.hidden = !canFinance && !canInvoice;
    elements.homePeople.hidden = !canPeople;
    elements.homeSuppliers.hidden = !canSuppliers;
    elements.birthdaySection.hidden = !canPeople;
    elements.homeSales.hidden = !canFinance;
    elements.homePurchases.hidden = !canFinance;
    elements.homeInvoice.hidden = !canInvoice;
    const isAdmin = Boolean(currentUser && currentUser.isAdmin);
    elements.sidebarFinanceGroup.hidden = !canFinance && !canInvoice && !isAdmin;
    document.getElementById('timesheetHistoryButton').hidden = !isAdmin;
    elements.sidebarAppAccess.hidden = !isAdmin;
    elements.peopleAppAccess.hidden = !isAdmin;
    elements.sidebarCompras.hidden = !canFinance;
    elements.sidebarVendas.hidden = !canFinance;
    document.getElementById('sidebarLucro').hidden = !canFinance;
    document.getElementById('sidebarFluxo').hidden = true; // Fluxo de caixa desabilitado (issue 64 cancelada)
    document.getElementById('homeProfitButton').hidden = !canFinance;
    document.getElementById('homeCashflowButton').hidden = true;
    elements.sidebarNotasFiscais.hidden = !canInvoice;
    billElements.bell.hidden = !canFinance;
    billElements.sidebarLink.hidden = !canFinance;
    billsPage.homeCard.hidden = !canFinance;
    document.getElementById('financeDescription').textContent = canFinance
      ? (canInvoice ? 'Selecione despesas, vendas, contas a pagar ou notas fiscais.' : 'Selecione despesas, vendas ou contas a pagar.')
      : 'Acesse as notas fiscais.';
    if (!canFinance) setBillsOpen(false);
    elements.sidebarPeopleGroup.hidden = !canPeople;
    elements.sidebarSupplierGroup.hidden = !canSuppliers;
    elements.homeFinance.querySelector('.home-choice-description').textContent = canFinance
      ? (canInvoice ? 'Despesas, vendas e notas fiscais.' : 'Despesas e vendas.')
      : 'Acesse as notas fiscais.';
    elements.accountUsersTab.hidden = !currentUser || !currentUser.isAdmin;
    elements.accountSettingsTab.hidden = visibleSettingsSections().length === 0;
    if (!currentUser || !currentUser.isAdmin) setAccountView('details');
  }

  // Configurações (Minha conta): cada seção do HTML tem data-settings-permission (finance, invoice, people, suppliers
  // ou admin) e só aparece para quem tem essa permissão. Para uma nova configuração, acrescente uma seção no index.html
  // e, se ela precisar carregar dados ao abrir, um item em settingsLoaders.
  const settingsLoaders = { settingsCashflow: () => loadCashflow(), settingsProducts: () => loadProducts({ force: true }).catch(error => salesStatusMessage(productForm.listStatus, error.message)), settingsCostAllocation: () => { renderProfitAllocations(); return loadProducts().then(renderProfitAllocations).catch(error => { document.getElementById('profitAllocationStatus').textContent = error.message || 'Não foi possível carregar os produtos.'; }); } };

  function settingsSectionAllowed(section) {
    if (section.id === 'settingsCashflow') return false; // Fluxo de caixa desabilitado
    const area = section.dataset.settingsPermission;
    return area === 'admin' ? Boolean(currentUser && currentUser.isAdmin) : hasPermission(area);
  }

  function visibleSettingsSections() {
    return [...document.querySelectorAll('#accountSettingsPage [data-settings-permission]')].filter(settingsSectionAllowed);
  }

  function setAccountView(view) {
    const selectedView = view === 'users' && currentUser && currentUser.isAdmin ? 'users'
      : view === 'settings' && visibleSettingsSections().length ? 'settings' : 'details';
    elements.accountDetailsPage.hidden = selectedView !== 'details';
    elements.accountUsersPage.hidden = selectedView !== 'users';
    elements.accountSettingsPage.hidden = selectedView !== 'settings';
    elements.accountDetailsTab.setAttribute('aria-selected', String(selectedView === 'details'));
    elements.accountUsersTab.setAttribute('aria-selected', String(selectedView === 'users'));
    elements.accountSettingsTab.setAttribute('aria-selected', String(selectedView === 'settings'));
    if (selectedView === 'users') renderAccountUsers();
    if (selectedView === 'settings') {
      document.querySelectorAll('#accountSettingsPage [data-settings-permission]').forEach(section => {
        section.hidden = !settingsSectionAllowed(section);
        if (!section.hidden && settingsLoaders[section.id]) settingsLoaders[section.id]();
      });
    }
  }

  function setInvoiceTab(view) {
    const tabs = [
      [elements.invoiceIssuedTab, elements.invoiceIssuedPage, 'issued'],
      [elements.invoiceLaunchedTab, elements.invoiceLaunchedPage, 'launched'],
      [elements.invoiceControlTab, elements.invoiceControlPage, 'control']
    ];
    tabs.forEach(([tab, panel, key]) => {
      const selected = key === view;
      tab.setAttribute('aria-selected', String(selected));
      panel.hidden = !selected;
    });
    // fiscal.js (integração Brasil NFe) carrega as notas quando a aba Emitidas abre.
    document.dispatchEvent(new CustomEvent('gelobb:invoice-tab', { detail: { view } }));
  }

  // Ponte mínima para fiscal.js: só entrega o token da sessão atual e encerra a sessão expirada.
  window.gelobbPanel = Object.freeze({
    async accessToken() {
      if (!supabaseClient) throw new Error('O Supabase ainda não foi configurado.');
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      if (!data.session) throw new Error('Sua sessão expirou. Entre novamente.');
      return data.session.access_token;
    },
    endSession: message => endSession(message)
  });

  async function renderAccountUsers() {
    elements.accountUsersList.replaceChildren();
    let response;
    try {
      response = await adminUserRequest('GET');
    } catch (error) {
      setAccountStatus(
        elements.duplicateUserStatus,
        error instanceof Error ? error.message : 'Não foi possível carregar os usuários.'
      );
      return;
    }
    userAccounts = response.users.map(user => ({
      ...user,
      isAdmin: user.is_admin,
      permissions: user.permissions || {}
    }));
    userAccounts.forEach((user, index) => {
      const card = document.createElement('article');
      card.className = 'account-user';
      const heading = document.createElement('div');
      heading.className = 'account-user-heading';
      const name = document.createElement('h3');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'account-user-toggle';
      toggle.textContent = user.username;
      toggle.id = `accountUserToggle-${index}`;
      toggle.dataset.userToggle = '';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-controls', `accountUserPermissions-${index}`);
      name.append(toggle);
      const role = document.createElement('span');
      role.textContent = user.isAdmin ? 'Administrador' : 'Usuário';
      const actions = document.createElement('div');
      actions.className = 'account-user-actions';
      actions.append(role);
      if (currentUser && currentUser.isAdmin && user.user_id !== currentUser.id) {
        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'button account-user-delete';
        deleteButton.textContent = 'Excluir';
          deleteButton.dataset.deleteUser = user.user_id;
        deleteButton.setAttribute('aria-label', `Excluir usuário ${user.username}`);
        actions.append(deleteButton);
      }
      heading.append(name, actions);
      const permissions = document.createElement('div');
      permissions.className = 'account-permissions account-user-permissions';
      permissions.id = `accountUserPermissions-${index}`;
      permissions.hidden = true;
      permissions.setAttribute('role', 'region');
      permissions.setAttribute('aria-labelledby', toggle.id);
      const legend = document.createElement('span');
      legend.textContent = 'Áreas liberadas';
      legend.className = 'account-notice';
      permissions.append(legend);
      permissionAreas.forEach(area => {
        const label = document.createElement('label');
        label.className = 'account-permission-option';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = Boolean(user.permissions[area.key]);
        checkbox.disabled = !currentUser || !currentUser.isAdmin || user.user_id === currentUser.id;
        checkbox.dataset.userAccess = area.key;
        checkbox.dataset.userId = user.user_id;
        checkbox.setAttribute('aria-label', `${area.label} para ${user.username}`);
        label.append(checkbox, document.createTextNode(area.label));
        permissions.append(label);
      });
      card.append(heading, permissions);
      elements.accountUsersList.append(card);
    });
  }

  function setDuplicatePermissionDefaults() {
    elements.duplicateAccessFinance.checked = false;
    elements.duplicateAccessInvoice.checked = false;
    elements.duplicateAccessPeople.checked = false;
    elements.duplicateAccessSuppliers.checked = false;
  }

  function showAccountPage() {
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = false;
    elements.home.hidden = false;
    elements.accountProfileStatus.textContent = '';
    elements.duplicateUserStatus.textContent = '';
    elements.accountLoginValue.textContent = currentUser ? currentUser.username : '—';
    discardPendingProfilePhoto();
    elements.accountProfileForm.reset();
    elements.accountFullName.value = currentUser ? currentUser.fullName || '' : '';
    elements.accountEmailValue.textContent = currentUser ? currentUser.email || '—' : '—';
    elements.accountBirthDate.value = currentUser ? currentUser.birthDate || '' : '';
    renderAccountPhotoPreview();
    elements.duplicateUserForm.reset();
    setDuplicatePermissionDefaults();
    applyUserAccess();
    setAccountView('details');
    setSidebarSelection('account');
    elements.accountDetailsTab.focus();
  }

  function showAccessDenied(area) {
    showHome();
    elements.homeAccessMessage.textContent = `Seu usuário não tem acesso à área ${area}.`;
  }

  function setAccountStatus(element, message, success = false) {
    element.textContent = message;
    element.style.color = success ? '#1f7a4f' : '#b42318';
  }

  function discardPendingProfilePhoto() {
    if (pendingProfilePhotoUrl) URL.revokeObjectURL(pendingProfilePhotoUrl);
    pendingProfilePhotoUrl = null;
    pendingProfilePhotoFile = null;
  }

  function renderAccountPhotoPreview() {
    const photoUrl = pendingProfilePhotoUrl || (currentUser && currentUser.profilePhotoUrl) || '';
    const fallbackName = elements.accountFullName.value.trim() || (currentUser && currentUser.username) || 'U';
    elements.accountPhotoFallback.textContent = fallbackName.trim().charAt(0).toLocaleUpperCase('pt-BR') || 'U';
    elements.accountPhotoFallback.hidden = Boolean(photoUrl);
    elements.accountPhotoPreview.hidden = !photoUrl;
    if (photoUrl) elements.accountPhotoPreview.src = photoUrl;
    else elements.accountPhotoPreview.removeAttribute('src');
  }

  elements.accountFullName.addEventListener('input', renderAccountPhotoPreview);
  elements.accountPhotoInput.addEventListener('change', event => {
    discardPendingProfilePhoto();
    const file = event.target.files[0];
    if (!file) {
      renderAccountPhotoPreview();
      return;
    }
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      elements.accountPhotoInput.value = '';
      setAccountStatus(elements.accountProfileStatus, 'Selecione uma imagem JPG, PNG, WebP ou GIF.');
      renderAccountPhotoPreview();
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      elements.accountPhotoInput.value = '';
      setAccountStatus(elements.accountProfileStatus, 'A foto de perfil deve ter no máximo 5 MB.');
      renderAccountPhotoPreview();
      return;
    }
    try {
      pendingProfilePhotoUrl = URL.createObjectURL(file);
      pendingProfilePhotoFile = file;
    } catch (error) {
      elements.accountPhotoInput.value = '';
      setAccountStatus(elements.accountProfileStatus, 'Não foi possível carregar a foto. Tente novamente.');
      renderAccountPhotoPreview();
      return;
    }
    renderAccountPhotoPreview();
    setAccountStatus(elements.accountProfileStatus, 'Prévia atualizada. Salve os dados pessoais para aplicar a foto.', true);
  });

  elements.accountProfileForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!currentUser) {
      setAccountStatus(elements.accountProfileStatus, 'Faça login para atualizar seus dados pessoais.');
      return;
    }
    const submitButton = elements.accountProfileForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const updates = {
        full_name: elements.accountFullName.value.trim(),
        birth_date: elements.accountBirthDate.value || null
      };
      if (pendingProfilePhotoFile) {
        const safeName = pendingProfilePhotoFile.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-100) || 'foto';
        const path = `profile/${currentUser.id}/${crypto.randomUUID()}-${safeName}`;
        const { error: uploadError } = await supabaseClient.storage
          .from(dashboardFileBucket)
          .upload(path, pendingProfilePhotoFile, {
            upsert: false,
            contentType: pendingProfilePhotoFile.type || 'application/octet-stream'
          });
        if (uploadError) throw uploadError;
        updates.profile_photo_path = path;
      }

      const { error: profileError } = await supabaseClient
        .from('user_profiles')
        .update(updates)
        .eq('user_id', currentUser.id);
      if (profileError) throw profileError;

      currentUser.fullName = updates.full_name;
      currentUser.birthDate = updates.birth_date || '';
      if (updates.profile_photo_path) {
        const { data: photo, error: photoError } = await supabaseClient.storage
          .from(dashboardFileBucket)
          .createSignedUrl(updates.profile_photo_path, 24 * 60 * 60);
        if (photoError) throw photoError;
        currentUser.profilePhotoPath = updates.profile_photo_path;
        currentUser.profilePhotoUrl = photo.signedUrl;
        discardPendingProfilePhoto();
      }
      renderAccountPhotoPreview();
      applyUserAccess();
      setAccountStatus(
        elements.accountProfileStatus,
        'Dados pessoais salvos.',
        true
      );
    } catch (error) {
      setAccountStatus(
        elements.accountProfileStatus,
        error instanceof Error ? error.message : 'Não foi possível salvar os dados pessoais.'
      );
    } finally {
      submitButton.disabled = false;
    }
  });

  elements.duplicateUserForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!currentUser || !currentUser.isAdmin) {
      setAccountStatus(elements.duplicateUserStatus, 'Somente administradores podem liberar acessos.');
      return;
    }
    const email = elements.duplicateEmail.value.trim().toLowerCase();
    const username = elements.duplicateUsername.value.trim();
    if (username.length < 3 || username.length > 50) {
      setAccountStatus(elements.duplicateUserStatus, 'O nome de usuário deve ter entre 3 e 50 caracteres.');
      elements.duplicateUsername.focus();
      return;
    }
    if (userAccounts.some(account =>
      account.username.toLowerCase() === username.toLowerCase() ||
      account.email.toLowerCase() === email
    )) {
      setAccountStatus(elements.duplicateUserStatus, 'Já existe uma conta com esse nome de usuário ou e-mail.');
      elements.duplicateUsername.focus();
      return;
    }
    const submitButton = elements.duplicateUserForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const permissions = {
        finance: elements.duplicateAccessFinance.checked,
        invoice: elements.duplicateAccessInvoice.checked,
        people: elements.duplicateAccessPeople.checked,
        suppliers: elements.duplicateAccessSuppliers.checked
      };
      await adminUserRequest('POST', { email, username, permissions });
      elements.duplicateUserForm.reset();
      setDuplicatePermissionDefaults();
      setAccountStatus(elements.duplicateUserStatus, `Acesso liberado para ${email}. A pessoa já pode entrar com o Google.`, true);
      await renderAccountUsers();
    } catch (error) {
      setAccountStatus(
        elements.duplicateUserStatus,
        error instanceof Error ? error.message : 'Não foi possível liberar o acesso.'
      );
    } finally {
      submitButton.disabled = false;
    }
  });

  elements.accountUsersList.addEventListener('change', async event => {
    const checkbox = event.target.closest('input[data-user-access]');
    if (!checkbox) return;
    const user = userAccounts.find(account => account.user_id === checkbox.dataset.userId);
    const area = permissionAreas.find(item => item.key === checkbox.dataset.userAccess);
    if (!currentUser || !currentUser.isAdmin || !user || user.user_id === currentUser.id || !area) {
      await renderAccountUsers();
      setAccountStatus(elements.duplicateUserStatus, 'Não foi possível alterar essa permissão.');
      return;
    }
    checkbox.disabled = true;
    try {
      await adminUserRequest('PATCH', {
        userId: user.user_id,
        area: area.key,
        allowed: checkbox.checked
      });
      user.permissions[area.key] = checkbox.checked;
      setAccountStatus(
        elements.duplicateUserStatus,
        `${area.label} ${checkbox.checked ? 'liberado para' : 'bloqueado para'} ${user.username}.`,
        true
      );
    } catch (error) {
      checkbox.checked = !checkbox.checked;
      setAccountStatus(
        elements.duplicateUserStatus,
        error instanceof Error ? error.message : 'Não foi possível alterar essa permissão.'
      );
    } finally {
      checkbox.disabled = user.user_id === currentUser.id;
    }
  });

  elements.accountUsersList.addEventListener('click', async event => {
    const toggle = event.target.closest('button[data-user-toggle]');
    if (toggle) {
      const permissions = document.getElementById(toggle.getAttribute('aria-controls'));
      if (!permissions) {
        setAccountStatus(elements.duplicateUserStatus, 'Não foi possível exibir as áreas liberadas.');
        return;
      }
      const expanded = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!expanded));
      permissions.hidden = expanded;
      return;
    }
    const deleteButton = event.target.closest('button[data-delete-user]');
    if (!deleteButton) return;
    const user = userAccounts.find(account => account.user_id === deleteButton.dataset.deleteUser);
    if (!currentUser || !currentUser.isAdmin || !user || user.user_id === currentUser.id) {
      await renderAccountUsers();
      setAccountStatus(elements.duplicateUserStatus, 'Não foi possível excluir esse usuário.');
      return;
    }
    if (!window.confirm(`Tem certeza de que deseja excluir o usuário "${user.username}"?`)) return;
    try {
      await adminUserRequest('DELETE', { userId: user.user_id });
      setAccountStatus(elements.duplicateUserStatus, `Usuário ${user.username} excluído.`, true);
      await renderAccountUsers();
    } catch (error) {
      setAccountStatus(
        elements.duplicateUserStatus,
        error instanceof Error ? error.message : 'Não foi possível excluir esse usuário.'
      );
    }
  });

  window.addEventListener('pageshow', () => {
    googleLoginButton.disabled = !supabaseClient;
  });

  googleLoginButton.addEventListener('click', async () => {
    if (!supabaseClient) {
      loginError.textContent = 'O login ainda não está configurado no Vercel.';
      return;
    }
    googleLoginButton.disabled = true;
    loginError.textContent = '';
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/`
      }
    });
    if (error) {
      googleLoginButton.disabled = false;
      loginError.textContent = 'Não foi possível iniciar o login com o Google. Tente novamente.';
    }
  });

  function showHome() {
    closeSidebar();
    homePage.hidden = false;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = true;
    setSidebarSelection('main');
    setError('');
    elements.homeAccessMessage.textContent = '';
    renderBirthdays();
    [elements.homeFinance, elements.homePeople, elements.homeSuppliers].find(card => !card.hidden)?.focus();
  }

  function showFinanceHome(focusFirstCard = true) {
    if (!hasPermission('finance') && !hasPermission('invoice')) {
      showAccessDenied('Financeiro');
      return;
    }
    homePage.hidden = true;
    financePage.hidden = false;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('finance');
    setError('');
    if (focusFirstCard) [document.getElementById('homeProfitButton'), elements.homeSales, elements.homePurchases, elements.homeInvoice].find(card => !card.hidden)?.focus();
  }

  function showPeopleHome(focusFirstCard = true) {
    if (!hasPermission('people')) {
      showAccessDenied('Gestão de pessoas');
      return;
    }
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = false;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('people');
    setError('');
    if (focusFirstCard) elements.peopleTimesheet.focus();
  }

  function showSupplierHome(focusFirstCard = true) {
    if (!hasPermission('suppliers')) {
      showAccessDenied('Gestão de fornecedores');
      return;
    }
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = false;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('supplierManagement');
    setError('');
    if (focusFirstCard) elements.supplierContracts.focus();
  }

  function showModule(module) {
    if (module === 'sales') {
      showSales('summary');
      return;
    }
    if (!hasPermission('finance')) {
      showAccessDenied('Financeiro');
      return;
    }
    closeSidebar();
    activeModule = module;
    if (module === 'expenses') loadExpenseBackupNotice();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = false;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('purchases');
    setError('');
    syncModule();
    elements.upload.focus();
  }

  function showPlaceholder(section) {
    const requiredArea = section === 'invoice'
      ? 'invoice'
      : ['timesheet', 'payroll'].includes(section)
        ? 'people'
        : ['supplierContracts', 'contracts'].includes(section)
          ? 'suppliers'
          : null;
    if (requiredArea && !hasPermission(requiredArea)) {
      showAccessDenied(requiredArea === 'people' ? 'Gestão de pessoas' : requiredArea === 'suppliers' ? 'Gestão de fornecedores' : 'Notas Fiscais');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = section !== 'invoice';
    if (section === 'invoice') setInvoiceTab('issued');
    elements.timesheetPage.hidden = section !== 'timesheet';
    elements.payrollPage.hidden = section !== 'payroll';
    const contractCategory = section === 'supplierContracts' || section === 'contracts'
      ? 'suppliers'
      : null;
    elements.contractsPage.hidden = !contractCategory;
    elements.home.hidden = false;
    setSidebarSelection(section);
    setError('');
    if (contractCategory) {
      setContractCategory(contractCategory);
      elements.contractsHeading.textContent = 'Gestão de fornecedores';
      elements.contractsDescription.textContent = 'Consulte e gerencie contratos de fornecedores.';
      elements.supplierContractsTab.textContent = 'Contratos';
      renderContractRecords();
    }
    if (section === 'timesheet') renderTimesheetPage();
    if (section === 'payroll') renderPayrollPage();
    elements.accountPage.hidden = true;
    elements.home.focus();
  }

  const desktopQuery = window.matchMedia('(min-width: 901px)');

  function updateSidebarExpanded() {
    const shown = desktopQuery.matches
      ? !dashboardApp.classList.contains('sidebar-hidden')
      : elements.sidebarShell.classList.contains('open');
    elements.sidebarToggle.setAttribute('aria-expanded', String(shown));
    elements.sidebarToggle.setAttribute('aria-label', shown ? 'Ocultar menu' : 'Mostrar menu');
  }

  function setProfileMenuOpen(open) {
    elements.profileMenu.hidden = !open;
    elements.accountButton.setAttribute('aria-expanded', String(open));
    elements.accountButton.classList.toggle('menu-open', open);
  }

  const sectionTrails = {
    main: ['Início'],
    finance: ['Financeiro'],
    purchases: ['Financeiro', 'Despesas'],
    sales: ['Financeiro', 'Vendas'],
    bills: ['Financeiro', 'Contas a pagar'],
    profit: ['Financeiro', 'Lucro mensal'],
    cashflow: ['Financeiro', 'Fluxo de caixa'],
    invoice: ['Financeiro', 'Notas fiscais'],
    people: ['Gestão de pessoas'],
    timesheet: ['Gestão de pessoas', 'Folha de ponto'],
    payroll: ['Gestão de pessoas', 'Folha de pagamentos'],
    persons: ['Gestão de pessoas', 'Pessoas'],
    appAccess: ['Gestão de pessoas', 'Acessos ao app'],
    audit: ['Minha conta', 'Histórico de alterações'],
    sheetQueue: ['Minha conta', 'Fila da planilha'],
    supplierManagement: ['Gestão de fornecedores'],
    supplierContracts: ['Gestão de fornecedores', 'Contratos'],
    account: ['Minha conta']
  };

  function renderTopbarTrail(section) {
    const parts = sectionTrails[section] || ['Início'];
    elements.topbarTrail.replaceChildren();
    parts.forEach((part, index) => {
      if (index > 0) elements.topbarTrail.append(' / ');
      const span = document.createElement('span');
      span.textContent = part;
      if (index === parts.length - 1) {
        span.className = 'current';
        span.setAttribute('aria-current', 'page');
      }
      elements.topbarTrail.append(span);
    });
  }

  function renderTodayLabels() {
    const text = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
    const label = text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);
    document.querySelectorAll('.js-today').forEach(node => { node.textContent = label; });
  }
  renderTodayLabels();

  function setSidebarOpen(open) {
    elements.sidebarShell.classList.toggle('open', open);
    if (!open && elements.sidebarShell.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    updateSidebarExpanded();
  }

  // ---------- Vendas (lançamentos e funcionários: acesso master do administrador) ----------
  const salesApp = {
    page: document.getElementById('salesAppPage'),
    sheetStatus: document.getElementById('salesSheetStatus'),
    header: document.getElementById('salesArea'),
    areaStatus: document.getElementById('salesAreaStatus'),
    summaryTab: document.getElementById('salesSummaryTab'),
    sourcesTab: document.getElementById('salesSourcesTab'),
    sourcesPanel: document.getElementById('salesSourcesPanel'),
    status: document.getElementById('salesAppStatus'),
    editForm: document.getElementById('salesEditForm'),
    editStatus: document.getElementById('salesEditStatus'),
    editCancel: document.getElementById('salesEditCancel'),
    edit: {
      date: document.getElementById('salesEditDate'),
      seller: document.getElementById('salesEditSeller'),
      address: document.getElementById('salesEditAddress'),
      items: document.getElementById('salesEditItems'),
      addItem: document.getElementById('salesEditAddItem'),
      payment: document.getElementById('salesEditPayment'),
      notes: document.getElementById('salesEditNotes')
    },
    employeeStatus: document.getElementById('salesEmployeeStatus'),
    personsStatus: document.getElementById('personsStatus'),
    personsList: document.getElementById('personsList'),
    personsSearch: document.getElementById('personsSearch'),
    personsShowArchived: document.getElementById('personsShowArchived'),
    personsCount: document.getElementById('personsCount'),
    personsListPanel: document.getElementById('personsListPanel'),
    personDetail: document.getElementById('personDetailPanel'),
    personNewButton: document.getElementById('personNewButton'),
    personActionStatus: document.getElementById('personActionStatus'),
    personFormStatus: document.getElementById('personFormStatus'),
    personForm: document.getElementById('personForm'),
    personSaveButton: document.getElementById('personSaveButton'),
    personFields: {
      name: document.getElementById('personName'),
      document: document.getElementById('personDocument'),
      birthDate: document.getElementById('personBirthDate'),
      phone: document.getElementById('personPhone'),
      email: document.getElementById('personEmail')
    },
    personTabContracts: document.getElementById('personTabContracts'),
    personTabAccess: document.getElementById('personTabAccess'),
    personTabTimesheet: document.getElementById('personTabTimesheet'),
    personTimesheetMonth: document.getElementById('personTimesheetMonth'),
    personTimesheetBody: document.getElementById('personTimesheetBody'),
    personArchiveButton: document.getElementById('personArchiveButton'),
    personDeleteButton: document.getElementById('personDeleteButton'),
    personAccessBody: document.getElementById('personAccessBody'),
    employeeList: document.getElementById('salesEmployeeList'),
    employeeCount: document.getElementById('salesEmployeesCount'),
    closingTab: document.getElementById('salesClosingTab'),
    closingPanel: document.getElementById('salesClosingPanel'),
    closingDate: document.getElementById('salesClosingDate'),
    closingRefresh: document.getElementById('salesClosingRefresh'),
    closingSummary: document.getElementById('salesClosingSummary'),
    closingStatus: document.getElementById('salesClosingStatus'),
    closingList: document.getElementById('salesClosingList'),
    closingCount: document.getElementById('salesClosingCount'),
    pendingDays: document.getElementById('salesClosingPendingDays')
  };
  let editingSaleId = null;

  async function salesAdminRequest(method, query, payload) {
    if (!supabaseClient) throw new Error('O Supabase ainda não foi configurado.');
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) throw new Error('Sua sessão expirou. Entre novamente.');
    const response = await fetch(`/api/sales-admin${query || ''}`, {
      method,
      headers: {
        Authorization: `Bearer ${sessionData.session.access_token}`,
        ...(payload ? { 'Content-Type': 'application/json' } : {})
      },
      body: payload ? JSON.stringify(payload) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      result = {};
    }
    if (response.status === 401) {
      await endSession('Sua sessão expirou. Entre novamente.');
      throw new Error('Sua sessão expirou. Entre novamente.');
    }
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.');
    return result;
  }

  function salesStatusMessage(element, message, success = false) {
    element.textContent = message;
    element.style.color = success ? '#1f7a4f' : '#b42318';
  }

  function formatIsoDate(iso) {
    const [year, month, day] = String(iso).split('-');
    return `${day}/${month}/${year}`;
  }

  // Área única de vendas. Abas: summary (painel), closing (fechamento do dia) e sources (planilhas).
  // Os lançamentos do app (corrigir, excluir, reenviar) ficam em Minha conta › Fila da planilha (só administrador).
  // O A receber (baixa das vendas á receber) fica dentro do Resumo.
  function showSales(view) {
    if (!hasPermission('finance')) {
      showAccessDenied('Financeiro');
      return;
    }
    const entering = salesApp.header.hidden;
    salesView = view;
    activeModule = 'sales';
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = salesView !== 'summary';
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('sales');
    setError('');
    [
      [salesApp.summaryTab, 'summary', null],
      [salesApp.closingTab, 'closing', salesApp.closingPanel],
      [salesApp.sourcesTab, 'sources', salesApp.sourcesPanel]
    ].forEach(([tab, key, panel]) => {
      tab.setAttribute('aria-selected', String(salesView === key));
      if (panel) panel.hidden = salesView !== key;
    });
    if (salesView === 'summary') syncModule();
    if (salesView === 'sources') renderSalesSources();
    if (salesView === 'summary' && !entering) loadReceivables();
    if (salesView === 'closing') {
      if (!salesApp.closingDate.value) salesApp.closingDate.value = saoPauloToday();
      salesApp.closingDate.max = saoPauloToday();
      loadSalesClosing();
      loadPendingClosings();
    }
    if (entering) {
      loadAppSheet();
      if (salesView !== 'closing') loadPendingClosings();
      closeReceivableForm();
      loadReceivables();
    }
  }

  function salesCell(row, text, className) {
    const cell = document.createElement('td');
    cell.textContent = text;
    if (className) cell.className = className;
    row.append(cell);
    return cell;
  }

  function salesActionButton(label, action, id, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = danger ? 'bills-row-icon bills-row-delete' : 'contract-edit-button';
    button.dataset.saleAction = action;
    button.dataset.saleId = id;
    if (danger) {
      // Ação destrutiva como ícone, para a coluna caber sem rolagem lateral.
      button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 7h14M10 11v6m4-6v6M9 7l1-3h4l1 3M7 7l1 13h8l1-13" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      button.setAttribute('aria-label', `${label} venda`);
      button.title = `${label} venda`;
    } else {
      button.textContent = label;
    }
    return button;
  }

  // ---------- Produtos (cadastro em Configurações; usados nas vendas) ----------
  const productsState = { list: [], loading: false, loaded: false, editingId: null };

  async function loadProducts({ force = false } = {}) {
    if (productsState.loading || (productsState.loaded && !force)) return;
    productsState.loading = true;
    try {
      const result = await salesAdminRequest('GET', '?view=products');
      productsState.list = result.products;
      productsState.loaded = true;
    } finally {
      productsState.loading = false;
    }
    renderProductsSettings();
  }

  // Uma linha do editor: produto, quantidade, valor unitário e total. keepIds: produtos desativados que a venda já tem.
  function addSaleItemRow(item, keepIds = new Set()) {
    const options = productsState.list.filter(product => product.active || keepIds.has(product.id));
    const used = new Set([...salesApp.edit.items.querySelectorAll('select')].map(select => select.value));
    if (!item && !options.some(product => !used.has(product.id))) {
      salesStatusMessage(salesApp.editStatus, 'Todos os produtos já estão na venda.');
      return;
    }
    const row = document.createElement('div');
    row.className = 'sale-item-row';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Produto');
    options.forEach(product => {
      const option = new Option(product.active ? product.name : `${product.name} (desativado)`, product.id);
      select.add(option);
    });
    const initial = item ? item.productId : (options.find(product => !used.has(product.id)) || options[0] || {}).id;
    if (initial) select.value = initial;
    const qty = document.createElement('input');
    qty.type = 'number'; qty.min = '1'; qty.max = '100000'; qty.step = '1'; qty.inputMode = 'numeric';
    qty.className = 'sale-item-qty';
    qty.setAttribute('aria-label', 'Quantidade');
    qty.placeholder = 'Qtd.';
    qty.value = item ? item.qty : '';
    const price = document.createElement('input');
    price.type = 'number'; price.min = '0'; price.step = '0.01'; price.inputMode = 'decimal';
    price.className = 'sale-item-price';
    price.setAttribute('aria-label', 'Valor unitário (R$)');
    price.placeholder = 'R$ un.';
    const suggested = options.find(product => product.id === initial);
    price.value = item ? item.unitPrice : (suggested && suggested.defaultPrice !== null ? suggested.defaultPrice : '');
    const total = document.createElement('span');
    total.className = 'sale-item-total';
    const refresh = () => {
      const value = Number(qty.value) * Number(price.value);
      total.textContent = Number.isFinite(value) && value > 0 ? money.format(value) : '—';
    };
    qty.addEventListener('input', refresh);
    price.addEventListener('input', refresh);
    select.addEventListener('change', () => {
      const chosen = options.find(product => product.id === select.value);
      if (chosen && chosen.defaultPrice !== null && !price.value) price.value = chosen.defaultPrice;
      refresh();
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-quiet sale-item-remove';
    remove.textContent = 'Remover';
    const labelRemove = () => {
      const chosen = options.find(product => product.id === select.value);
      remove.setAttribute('aria-label', `Remover ${chosen ? chosen.name : 'produto'} da venda`);
    };
    labelRemove();
    select.addEventListener('change', labelRemove);
    remove.addEventListener('click', () => {
      row.remove();
      syncRemoveButtons();
    });
    row.append(select, qty, price, total, remove);
    refresh();
    salesApp.edit.items.append(row);
    syncRemoveButtons();
  }

  // A venda precisa de ao menos um item: com uma linha só, o botão Remover fica desabilitado.
  function syncRemoveButtons() {
    const rows = salesApp.edit.items.querySelectorAll('.sale-item-row');
    rows.forEach(row => { row.querySelector('.sale-item-remove').disabled = rows.length <= 1; });
  }

  salesApp.edit.addItem.addEventListener('click', () => {
    if (salesApp.edit.items.children.length >= 30) return;
    addSaleItemRow(null);
  });

  function renderProductsSettings() {
    const body = document.getElementById('productsBody');
    if (!body) return;
    body.replaceChildren();
    if (!productsState.list.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.className = 'empty-row';
      cell.colSpan = 7;
      cell.textContent = 'Nenhum produto cadastrado.';
      row.append(cell);
      body.append(row);
      return;
    }
    productsState.list.forEach(product => {
      const row = document.createElement('tr');
      if (!product.active) row.className = 'product-inactive';
      const name = document.createElement('td');
      name.textContent = product.featured ? `${product.name} ★` : product.name;
      name.title = `Chave: ${product.key}`;
      row.append(name);
      [product.unit, product.defaultPrice === null ? '—' : money.format(product.defaultPrice), product.group || '—', String(product.sortOrder), product.active ? 'Ativo' : 'Desativado'].forEach(text => {
        const cell = document.createElement('td');
        cell.textContent = text;
        row.append(cell);
      });
      const actions = document.createElement('td');
      actions.className = 'sales-actions';
      const group = document.createElement('div');
      group.className = 'sales-actions-group';
      const button = (label, action) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'contract-edit-button';
        element.dataset.productAction = action;
        element.dataset.productId = product.id;
        element.textContent = label;
        return element;
      };
      group.append(button('Editar', 'edit'), button(product.active ? 'Desativar' : 'Ativar', 'toggle'));
      if (!product.isSystem) group.append(button('Apagar', 'delete'));
      actions.append(group);
      row.append(actions);
      body.append(row);
    });
  }

  const productForm = {
    form: document.getElementById('productForm'),
    status: document.getElementById('productFormStatus'),
    listStatus: document.getElementById('productsStatus'),
    save: document.getElementById('productSave'),
    cancel: document.getElementById('productCancel'),
    openButton: document.getElementById('productNew'),
    name: document.getElementById('productName'),
    unit: document.getElementById('productUnit'),
    unitPlural: document.getElementById('productUnitPlural'),
    price: document.getElementById('productPrice'),
    group: document.getElementById('productGroup'),
    order: document.getElementById('productOrder'),
    featured: document.getElementById('productFeatured')
  };

  // O formulário fica escondido: só aparece para criar um produto novo ou editar um existente.
  function setProductFormOpen(open) {
    productForm.form.hidden = !open;
    productForm.openButton.hidden = open;
    productForm.openButton.setAttribute('aria-expanded', String(open));
  }

  function resetProductForm() {
    productsState.editingId = null;
    productForm.form.reset();
    productForm.order.value = '100';
    productForm.save.textContent = 'Adicionar produto';
    setProductFormOpen(false);
  }

  productForm.openButton.addEventListener('click', () => {
    productsState.editingId = null;
    productForm.form.reset();
    productForm.order.value = '100';
    productForm.save.textContent = 'Adicionar produto';
    productForm.status.textContent = '';
    productForm.listStatus.textContent = '';
    setProductFormOpen(true);
    productForm.name.focus();
  });

  function editProduct(product) {
    productsState.editingId = product.id;
    productForm.name.value = product.name;
    productForm.unit.value = product.unit;
    productForm.unitPlural.value = product.unitPlural;
    productForm.price.value = product.defaultPrice === null ? '' : String(product.defaultPrice).replace('.', ',');
    productForm.group.value = product.group;
    productForm.order.value = String(product.sortOrder);
    productForm.featured.checked = product.featured;
    productForm.save.textContent = 'Salvar produto';
    productForm.status.textContent = '';
    productForm.listStatus.textContent = '';
    setProductFormOpen(true);
    productForm.form.scrollIntoView({ block: 'nearest' });
    productForm.name.focus();
  }

  productForm.cancel.addEventListener('click', () => { resetProductForm(); productForm.status.textContent = ''; });

  productForm.form.addEventListener('submit', async event => {
    event.preventDefault();
    // Preço com vírgula ("9,50", "1.234,56") ou com ponto decimal ("9.50").
    const parseProductPrice = text => Number(text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text);
    const priceText = productForm.price.value.trim().replace(/\s|R\$/g, '');
    const name = productForm.name.value.trim();
    const emptyField = [[productForm.name, 'o nome'], [productForm.unit, 'a unidade'], [productForm.unitPlural, 'a unidade no plural']].find(([field]) => !field.value.trim());
    if (emptyField) {
      salesStatusMessage(productForm.status, `Informe ${emptyField[1]} do produto.`);
      emptyField[0].focus();
      return;
    }
    const payload = {
      name,
      unit: productForm.unit.value,
      unitPlural: productForm.unitPlural.value,
      defaultPrice: priceText === '' ? null : parseProductPrice(priceText),
      group: productForm.group.value,
      sortOrder: Number(productForm.order.value),
      featured: productForm.featured.checked
    };
    if (payload.defaultPrice !== null && !Number.isFinite(payload.defaultPrice)) {
      salesStatusMessage(productForm.status, 'Informe um preço sugerido válido ou deixe em branco.');
      return;
    }
    productForm.save.disabled = true;
    productForm.status.style.color = '';
    productForm.status.textContent = 'Salvando…';
    try {
      const editing = productsState.editingId;
      await salesAdminRequest('POST', '', editing ? { action: 'updateProduct', id: editing, ...payload } : { action: 'createProduct', ...payload });
      resetProductForm();
      await loadProducts({ force: true });
      salesStatusMessage(productForm.listStatus, editing ? 'Produto salvo.' : 'Produto adicionado. Ele já aparece no app de vendas.', true);
    } catch (error) {
      salesStatusMessage(productForm.status, error.message);
    } finally {
      productForm.save.disabled = false;
    }
  });

  document.getElementById('productsBody').addEventListener('click', async event => {
    const button = event.target.closest('[data-product-action]');
    if (!button) return;
    const product = productsState.list.find(entry => entry.id === button.dataset.productId);
    if (!product) return;
    const action = button.dataset.productAction;
    if (action === 'edit') {
      editProduct(product);
      return;
    }
    if (action === 'delete' && !window.confirm(`Apagar o produto “${product.name}”? Só é possível se ele ainda não tem nenhuma venda.`)) return;
    button.disabled = true;
    productForm.listStatus.style.color = '';
    try {
      if (action === 'delete') await salesAdminRequest('POST', '', { action: 'deleteProduct', id: product.id });
      else await salesAdminRequest('POST', '', { action: 'updateProduct', id: product.id, active: !product.active });
      if (productsState.editingId === product.id) resetProductForm();
      await loadProducts({ force: true });
      salesStatusMessage(productForm.listStatus, action === 'delete' ? 'Produto apagado.' : product.active ? 'Produto desativado.' : 'Produto ativado.', true);
    } catch (error) {
      button.disabled = false;
      salesStatusMessage(productForm.listStatus, error.message);
    }
  });

  function openSaleEditor(sale) {
    editingSaleId = sale.id;
    const field = salesApp.edit;
    field.date.value = sale.saleDate;
    field.seller.value = sale.sellerName;
    field.seller.readOnly = Boolean(sale.employeeId);
    field.address.value = sale.address;
    field.items.replaceChildren();
    const keep = new Set(sale.items.map(item => item.productId));
    sale.items.forEach(item => addSaleItemRow(item, keep));
    if (!sale.items.length) addSaleItemRow(null, keep);
    field.payment.value = sale.payment;
    field.notes.value = sale.notes || '';
    salesApp.editStatus.textContent = '';
    salesApp.status.textContent = '';
    salesApp.editForm.hidden = false;
    salesApp.editForm.scrollIntoView({ block: 'nearest' });
    field.address.focus();
  }

  function closeSaleEditor() {
    editingSaleId = null;
    salesApp.editForm.hidden = true;
  }

  async function runSaleAction(action, sale, button) {
    if (action === 'edit') {
      try {
        await loadProducts();
      } catch (error) {
        salesStatusMessage(salesApp.status, `Não foi possível carregar os produtos: ${error.message}`);
        return;
      }
      openSaleEditor(sale);
      return;
    }
    if (action === 'delete' && !window.confirm(`Excluir a venda de ${formatIsoDate(sale.saleDate)} em “${sale.address}”? A linha também sai da planilha de backup. Se o fechamento desse dia já foi conferido, ele volta para pendente.`)) return;
    button.disabled = true;
    salesApp.status.textContent = action === 'delete' ? 'Excluindo…' : 'Colocando na fila do backup…';
    salesApp.status.style.color = '';
    try {
      if (action === 'delete') {
        await salesAdminRequest('POST', '', { action: 'deleteSale', id: sale.id });
        if (editingSaleId === sale.id) closeSaleEditor();
        salesStatusMessage(salesApp.status, 'Venda excluída. A linha sai da planilha de backup em instantes.', true);
      } else {
        await salesAdminRequest('POST', '', { action: 'resyncSale', id: sale.id });
        salesStatusMessage(salesApp.status, 'Venda na fila do backup: ela chega na planilha em instantes.', true);
      }
      loadAppSheet();
      loadPendingClosings();
      await loadSheetQueue({ reset: true, silent: true });
    } catch (error) {
      button.disabled = false;
      salesStatusMessage(salesApp.status, error.message);
    }
  }

  salesApp.editCancel.addEventListener('click', () => {
    const saleId = editingSaleId;
    closeSaleEditor();
    // O foco volta ao botão Corrigir da própria venda (quem usa teclado não perde o lugar).
    const origin = [...document.querySelectorAll('[data-sale-action="edit"]')].find(button => button.dataset.saleId === saleId);
    if (origin) origin.focus();
  });
  salesApp.editForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!editingSaleId) return;
    const field = salesApp.edit;
    const items = [...field.items.querySelectorAll('.sale-item-row')].map(row => ({
      productId: row.querySelector('select').value,
      qty: Number(row.querySelector('.sale-item-qty').value),
      unitPrice: Number(String(row.querySelector('.sale-item-price').value).replace(',', '.'))
    }));
    const itemRows = [...field.items.querySelectorAll('.sale-item-row')];
    for (let index = 0; index < items.length; index += 1) {
      const productLabel = itemRows[index].querySelector('select').selectedOptions[0].text;
      const bad = !(Number.isInteger(items[index].qty) && items[index].qty >= 1 && items[index].qty <= 100000) ? ['.sale-item-qty', `Informe a quantidade de ${productLabel}.`]
        : !(items[index].unitPrice > 0 && items[index].unitPrice <= 100000) ? ['.sale-item-price', `Informe o valor unitário de ${productLabel}.`]
          : items.findIndex(other => other.productId === items[index].productId) !== index ? ['select', `${productLabel} aparece duas vezes. Some as quantidades.`]
            : null;
      if (bad) {
        salesStatusMessage(salesApp.editStatus, bad[1]);
        itemRows[index].querySelector(bad[0]).focus();
        return;
      }
    }
    const submit = salesApp.editForm.querySelector('[type="submit"]');
    submit.disabled = true;
    salesApp.editStatus.style.color = '';
    salesApp.editStatus.textContent = 'Salvando a correção…';
    try {
      const result = await salesAdminRequest('POST', '', {
        action: 'updateSale',
        id: editingSaleId,
        saleDate: field.date.value,
        sellerName: field.seller.value,
        address: field.address.value,
        items,
        payment: field.payment.value,
        notes: field.notes.value
      });
      closeSaleEditor();
      loadPendingClosings();
      salesStatusMessage(salesApp.status, 'Venda corrigida. A planilha de backup é atualizada em instantes.', true);
      loadAppSheet();
      await loadSheetQueue({ reset: true, silent: true });
    } catch (error) {
      salesStatusMessage(salesApp.editStatus, error.message);
    } finally {
      submit.disabled = false;
    }
  });

  // ---------- Fechamento do dia (conferência do dinheiro de cada entregador) ----------
  let salesClosing = null;

  function saoPauloToday() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  // Dia sem venda em dinheiro e sem conferência: não há dinheiro para conferir (PIX, cartão e boleto não passam pela mão do entregador).
  const noCashToCheck = seller => seller.closing.status === 'pendente' && !seller.closing.reopened && seller.byPayment.dinheiro.count === 0;

  const closingStatusLabel = closing => closing.status === 'conferido'
    ? 'Conferido'
    : closing.status === 'diferenca'
      ? 'Com diferença'
      : closing.reopened ? 'Reaberto' : 'Pendente';
  const closingStatusClass = closing => closing.status === 'conferido' ? '' : closing.status === 'diferenca' ? 'ended' : 'suspended';
  const signedMoney = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${money.format(Math.abs(value))}`;

  async function loadSalesClosing() {
    const date = salesApp.closingDate.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    salesApp.closingStatus.textContent = '';
    salesApp.closingSummary.textContent = 'Carregando…';
    salesApp.closingList.classList.add('is-loading');
    try {
      const result = await salesAdminRequest('GET', `?view=closing&date=${encodeURIComponent(date)}`);
      if (result.date !== salesApp.closingDate.value) return;
      salesClosing = result;
      salesApp.closingList.classList.remove('is-loading');
      renderSalesClosing();
    } catch (error) {
      salesApp.closingList.classList.remove('is-loading');
      salesClosing = null;
      salesApp.closingSummary.textContent = '—';
      renderSalesClosing(error.message);
    }
  }

  function closingElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function closingFigure(label, value, note, className) {
    const box = closingElement('div', className);
    box.append(closingElement('dt', '', label));
    const dd = closingElement('dd', '', value);
    if (note) dd.append(closingElement('small', '', note));
    box.append(dd);
    return box;
  }

  function renderSalesClosing(errorMessage) {
    const list = salesApp.closingList;
    list.replaceChildren();
    if (errorMessage || !salesClosing || !salesClosing.sellers.length) {
      list.append(closingElement('p', 'contract-empty', errorMessage || 'Nenhuma venda registrada pelo app nesse dia.'));
      if (!errorMessage && salesClosing) salesApp.closingSummary.textContent = `${formatIsoDate(salesClosing.date)} · nenhuma venda`;
      return;
    }
    const sellers = salesClosing.sellers;
    const pending = sellers.filter(seller => seller.employeeId && seller.closing.status === 'pendente' && !noCashToCheck(seller)).length;
    salesApp.closingSummary.textContent = `${formatIsoDate(salesClosing.date)} · ${money.format(salesClosing.cash)} em dinheiro de ${plural(sellers.length, 'vendedor', 'vendedores')} · ${pending ? plural(pending, 'pendente', 'pendentes') : 'tudo conferido'}`;

    sellers.forEach(seller => {
      const closing = seller.closing;
      const noCash = noCashToCheck(seller);
      const card = closingElement('article', `closing-card is-${noCash ? 'conferido' : closing.status}`);
      const head = closingElement('header', 'closing-card-head');
      const title = closingElement('div');
      title.append(closingElement('h3', '', seller.name), closingElement('p', '', `${plural(seller.count, 'venda', 'vendas')} · ${money.format(seller.total)} no total`));
      head.append(title, closingElement('span', `contract-status ${noCash ? '' : closingStatusClass(closing)}`.trim(), noCash ? 'Sem dinheiro' : closingStatusLabel(closing)));
      card.append(head);

      const by = seller.byPayment;
      const other = (code, label) => closingFigure(label, money.format(by[code].total), by[code].count ? plural(by[code].count, 'venda', 'vendas') : '');
      const figures = closingElement('dl', 'closing-figures');
      figures.append(
        closingFigure('Dinheiro esperado', money.format(seller.cash), plural(by.dinheiro.count, 'venda', 'vendas'), 'closing-expected'),
        other('pix', 'PIX'), other('cartao', 'Cartão'), other('boleto', 'Boleto'), other('a_receber', 'Á receber')
      );
      card.append(figures);

      if (!seller.employeeId) {
        card.append(closingElement('p', 'closing-meta', 'Vendas de um funcionário excluído do app: não dá para conferir por aqui.'));
        list.append(card);
        return;
      }

      // Sem dinheiro a conferir: só consulta, sem formulário.
      if (noCash) {
        card.append(closingElement('p', 'closing-meta', 'Nenhuma venda em dinheiro neste dia: não há o que conferir.'));
        list.append(card);
        return;
      }

      const form = closingElement('form', 'closing-form');
      form.noValidate = true;
      form.dataset.employeeId = seller.employeeId;
      const delivered = closingElement('label', 'contract-field', 'Entregue em dinheiro (R$)');
      const deliveredInput = document.createElement('input');
      Object.assign(deliveredInput, { type: 'number', min: '0', step: '0.01', inputMode: 'decimal', name: 'delivered', required: true });
      if (closing.deliveredCash !== undefined) deliveredInput.value = closing.deliveredCash.toFixed(2);
      delivered.append(deliveredInput);
      const diff = closingElement('div', 'closing-diff');
      const diffValue = closingElement('strong', '', '—');
      diffValue.setAttribute('aria-live', 'polite');
      diff.append(closingElement('span', '', 'Diferença'), diffValue);
      const notes = closingElement('label', 'contract-field closing-notes', 'Observação (obrigatória se houver diferença)');
      const notesInput = document.createElement('input');
      Object.assign(notesInput, { type: 'text', maxLength: 300, name: 'notes', placeholder: 'Ex.: gastou R$ 5 de gasolina' });
      // Dia reaberto: a observação antiga falava da diferença antiga; ela aparece na linha de baixo.
      notesInput.value = closing.reopened ? '' : closing.notes || '';
      notes.append(notesInput);
      const actions = closingElement('div', 'closing-actions');
      const confirmed = closing.status !== 'pendente' || closing.reopened;
      const submit = closingElement('button', 'button button-primary', confirmed ? 'Salvar conferência' : 'Conferir');
      submit.type = 'submit';
      actions.append(submit);
      if (closing.deliveredCash !== undefined) {
        const undo = closingElement('button', 'contract-end-button', 'Desfazer conferência');
        undo.type = 'button';
        undo.dataset.closingReopen = seller.employeeId;
        actions.append(undo);
      }
      form.append(delivered, diff, notes, actions);
      const status = closingElement('p', 'account-status closing-form-status');
      status.setAttribute('role', 'status');
      status.id = `closingStatus-${seller.employeeId}`;
      deliveredInput.setAttribute('aria-describedby', status.id);
      notesInput.setAttribute('aria-describedby', status.id);
      form.append(status);
      form.addEventListener('input', () => {
        if (!status.classList.contains('is-error')) return;
        status.textContent = '';
        status.classList.remove('is-error');
        deliveredInput.removeAttribute('aria-invalid');
        notesInput.removeAttribute('aria-invalid');
      });

      const updateDiff = () => {
        const value = deliveredInput.value === '' ? NaN : Number(deliveredInput.value);
        if (!Number.isFinite(value)) {
          diffValue.textContent = '—';
          diff.className = 'closing-diff';
          return;
        }
        const difference = Math.round(value * 100 - seller.cash * 100) / 100;
        diffValue.textContent = difference === 0 ? 'Sem diferença' : `${signedMoney(difference)} ${difference < 0 ? 'faltando' : 'sobrando'}`;
        diff.className = `closing-diff ${difference === 0 ? 'is-ok' : 'is-off'}`;
      };
      deliveredInput.addEventListener('input', updateDiff);
      updateDiff();
      card.append(form);

      if (closing.deliveredCash !== undefined) {
        const when = closing.confirmedAt ? new Date(closing.confirmedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        const parts = [`Conferido${closing.confirmedByName ? ` por ${closing.confirmedByName}` : ''}${when ? ` em ${when}` : ''}`];
        parts.push(`entregue ${money.format(closing.deliveredCash)} de ${money.format(closing.expectedCash)} esperados`);
        if (closing.notes) parts.push(`observação: “${closing.notes}”`);
        if (closing.reopened) parts.push(`uma venda foi corrigida ou excluída depois: o esperado agora é ${money.format(seller.cash)}. Confira de novo`);
        card.append(closingElement('p', `closing-meta${closing.reopened ? ' is-warning' : ''}`, parts.join(' · ') + '.'));
      }
      list.append(card);
    });
  }

  // Dias com venda ainda sem conferência (ou reabertos) nos últimos 30 dias, e o número na aba.
  let salesPending = null;

  async function loadPendingClosings() {
    try {
      salesPending = await salesAdminRequest('GET', '?view=pendingClosings');
    } catch (error) {
      salesPending = null;
      salesApp.closingCount.hidden = true;
      salesApp.pendingDays.textContent = error.message;
      return;
    }
    renderPendingClosings();
  }

  function renderPendingClosings() {
    if (!salesPending) return;
    const { count, days } = salesPending;
    salesApp.closingCount.hidden = count === 0;
    salesApp.closingCount.replaceChildren(String(count), closingElement('span', 'sr-only', count === 1 ? ' pendente' : ' pendentes'));
    const box = salesApp.pendingDays;
    box.replaceChildren();
    if (!days.length) {
      box.append(closingElement('p', 'closing-pending-empty', 'Nenhum dia pendente. Tudo conferido.'));
      return;
    }
    days.forEach(day => {
      const button = closingElement('button', 'closing-pending-day');
      button.type = 'button';
      button.dataset.pendingDate = day.date;
      button.setAttribute('aria-pressed', String(day.date === salesApp.closingDate.value));
      const date = day.date === saoPauloToday() ? `Hoje (${formatIsoDate(day.date).slice(0, 5)})` : formatIsoDate(day.date).slice(0, 5);
      button.append(
        closingElement('strong', '', date),
        closingElement('span', '', day.sellers.map(seller => seller.reopened ? `${seller.name} (reaberto)` : seller.name).join(', '))
      );
      box.append(button);
    });
  }

  salesApp.pendingDays.addEventListener('click', event => {
    const button = event.target.closest('[data-pending-date]');
    if (!button) return;
    salesApp.closingDate.value = button.dataset.pendingDate;
    renderPendingClosings();
    loadSalesClosing();
  });

  salesApp.closingList.addEventListener('submit', async event => {
    const form = event.target.closest('.closing-form');
    if (!form) return;
    event.preventDefault();
    const status = form.querySelector('.closing-form-status');
    const submit = form.querySelector('[type="submit"]');
    const raw = form.elements.delivered.value;
    const delivered = Number(raw);
    status.classList.add('is-error');
    if (raw === '' || !Number.isFinite(delivered) || delivered < 0) {
      status.textContent = 'Informe quanto foi entregue em dinheiro.';
      form.elements.delivered.setAttribute('aria-invalid', 'true');
      form.elements.delivered.focus();
      return;
    }
    const seller = salesClosing.sellers.find(entry => entry.employeeId === form.dataset.employeeId);
    const notes = form.elements.notes.value.trim();
    if (seller && Math.round(delivered * 100) !== Math.round(seller.cash * 100) && !notes) {
      status.textContent = 'Há diferença: explique na observação.';
      form.elements.notes.setAttribute('aria-invalid', 'true');
      form.elements.notes.focus();
      return;
    }
    submit.disabled = true;
    status.classList.remove('is-error');
    status.textContent = 'Salvando…';
    try {
      await salesAdminRequest('POST', '', { action: 'confirmClosing', employeeId: form.dataset.employeeId, date: salesClosing.date, delivered: Math.round(delivered * 100) / 100, notes });
      await Promise.all([loadSalesClosing(), loadPendingClosings()]);
      salesStatusMessage(salesApp.closingStatus, `Conferência de ${seller ? seller.name : 'vendedor'} salva.`, true);
    } catch (error) {
      submit.disabled = false;
      status.classList.add('is-error');
      status.textContent = error.message;
    }
  });

  salesApp.closingList.addEventListener('click', async event => {
    const button = event.target.closest('[data-closing-reopen]');
    if (!button) return;
    const seller = salesClosing.sellers.find(entry => entry.employeeId === button.dataset.closingReopen);
    if (!seller || !window.confirm(`Desfazer a conferência de ${seller.name} em ${formatIsoDate(salesClosing.date)}? O dia volta a ficar pendente e ${seller.name} volta a poder lançar vendas nesse dia.`)) return;
    button.disabled = true;
    try {
      await salesAdminRequest('POST', '', { action: 'reopenClosing', employeeId: seller.employeeId, date: salesClosing.date });
      await Promise.all([loadSalesClosing(), loadPendingClosings()]);
      salesStatusMessage(salesApp.closingStatus, `Conferência de ${seller.name} desfeita.`, true);
    } catch (error) {
      button.disabled = false;
      salesStatusMessage(salesApp.closingStatus, error.message);
    }
  });

  salesApp.closingTab.addEventListener('click', () => showSales('closing'));
  salesApp.closingDate.addEventListener('change', () => {
    renderPendingClosings();
    loadSalesClosing();
  });
  salesApp.closingRefresh.addEventListener('click', () => {
    loadSalesClosing();
    loadPendingClosings();
  });

  // ---------- A receber: baixa das vendas á receber ----------
  // A venda continua com pagamento á receber; a baixa (data, forma e quem deu) é um registro à parte,
  // guardado só no Supabase.
  const receivables = {
    panel: document.getElementById('salesReceivablesPanel'),
    summary: document.getElementById('receivablesSummary'),
    status: document.getElementById('receivablesStatus'),
    refresh: document.getElementById('receivablesRefresh'),
    openBody: document.getElementById('receivablesOpenBody'),
    form: document.getElementById('receivableForm'),
    formSale: document.getElementById('receivableFormSale'),
    date: document.getElementById('receivableDate'),
    method: document.getElementById('receivableMethod'),
    formStatus: document.getElementById('receivableFormStatus'),
    cancel: document.getElementById('receivableCancel'),
    save: document.getElementById('receivableSave'),
    data: null,
    saleId: null,
    request: 0
  };
  const RECEIVED_METHODS = { dinheiro: 'DINHEIRO', pix: 'PIX', cartao: 'CARTÃO', boleto: 'BOLETO' };

  function receivableEmptyRow(body, text, columns) {
    body.replaceChildren();
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = columns;
    cell.className = 'empty-row';
    cell.textContent = text;
  }

  function daysOpenText(days) {
    return days === 0 ? 'Hoje' : days === 1 ? '1 dia' : `${number.format(days)} dias`;
  }

  async function loadReceivables() {
    const request = ++receivables.request;
    receivables.refresh.disabled = true;
    try {
      const result = await salesAdminRequest('GET', '?view=receivables');
      if (request !== receivables.request) return;
      receivables.data = result;
      renderReceivables();
    } catch (error) {
      if (request !== receivables.request) return;
      receivables.data = null;
        receivables.summary.textContent = '—';
      receivableEmptyRow(receivables.openBody, error.message, 6);
    } finally {
      if (request === receivables.request) receivables.refresh.disabled = false;
    }
  }

  function renderReceivables() {
    const data = receivables.data;
    if (!data) return;
    const { open, openTotal } = data;
    receivables.summary.textContent = open.length
      ? `${number.format(open.length)} ${open.length === 1 ? 'venda' : 'vendas'} em aberto · ${money.format(openTotal)}`
      : 'Nenhuma venda á receber em aberto.';

    if (!open.length) receivableEmptyRow(receivables.openBody, 'Nada a receber. Todas as vendas á receber já tiveram baixa.', 6);
    else {
      receivables.openBody.replaceChildren();
      open.forEach(sale => {
        const row = receivables.openBody.insertRow();
        if (sale.id === receivables.saleId) row.className = 'is-selected';
        salesCell(row, formatIsoDate(sale.saleDate));
        salesCell(row, sale.sellerName);
        salesCell(row, sale.address);
        salesCell(row, money.format(sale.total), 'amount');
        const daysCell = row.insertCell();
        const badge = closingElement('span', `receivable-days${sale.daysOpen > 30 ? ' is-very-late' : sale.daysOpen > 7 ? ' is-late' : ''}`, daysOpenText(sale.daysOpen));
        daysCell.append(badge);
        const actionsCell = row.insertCell();
        actionsCell.className = 'sales-actions';
        const button = closingElement('button', 'contract-edit-button', 'Dar baixa');
        button.type = 'button';
        button.dataset.receivableSettle = sale.id;
        button.setAttribute('aria-label', `Dar baixa na venda de ${formatIsoDate(sale.saleDate)}, ${sale.address}, ${money.format(sale.total)}`);
        actionsCell.append(button);
      });
    }
  }

  function openReceivableForm(sale) {
    receivables.saleId = sale.id;
    receivables.formSale.textContent = `${formatIsoDate(sale.saleDate)} · ${sale.sellerName} · ${sale.address} · ${money.format(sale.total)}`;
    receivables.date.value = saoPauloToday();
    receivables.date.min = sale.saleDate;
    receivables.date.max = saoPauloToday();
    receivables.method.value = '';
    receivables.formStatus.textContent = '';
    receivables.save.disabled = false;
    [receivables.date, receivables.method].forEach(field => field.removeAttribute('aria-invalid'));
    receivables.form.hidden = false;
    renderReceivables();
    receivables.form.scrollIntoView({ block: 'nearest' });
    receivables.method.focus();
  }

  function closeReceivableForm() {
    receivables.saleId = null;
    receivables.form.hidden = true;
  }

  receivables.openBody.addEventListener('click', event => {
    const button = event.target.closest('[data-receivable-settle]');
    if (!button || !receivables.data) return;
    const sale = receivables.data.open.find(item => item.id === button.dataset.receivableSettle);
    if (sale) openReceivableForm(sale);
  });

  receivables.cancel.addEventListener('click', () => {
    closeReceivableForm();
    renderReceivables();
  });

  receivables.form.addEventListener('submit', async event => {
    event.preventDefault();
    const sale = receivables.data && receivables.data.open.find(item => item.id === receivables.saleId);
    if (!sale) return;
    const receivedOn = receivables.date.value;
    const method = receivables.method.value;
    [receivables.date, receivables.method].forEach(field => field.removeAttribute('aria-invalid'));
    const invalid = (field, message) => {
      field.setAttribute('aria-invalid', 'true');
      salesStatusMessage(receivables.formStatus, message);
      field.focus();
    };
    if (!receivedOn) return invalid(receivables.date, 'Informe a data do recebimento.');
    if (receivedOn > saoPauloToday()) return invalid(receivables.date, 'A data do recebimento não pode ser depois de hoje.');
    if (receivedOn < sale.saleDate) return invalid(receivables.date, 'A data do recebimento não pode ser antes da venda.');
    if (!method) return invalid(receivables.method, 'Escolha a forma do recebimento.');
    receivables.save.disabled = true;
    salesStatusMessage(receivables.formStatus, 'Salvando…', true);
    try {
      await salesAdminRequest('POST', '', { action: 'settleSale', saleId: sale.id, receivedOn, method });
      closeReceivableForm();
      await loadReceivables();
      salesStatusMessage(receivables.status, `Baixa dada: ${sale.address}, ${money.format(sale.total)}, recebido em ${formatIsoDate(receivedOn)} (${RECEIVED_METHODS[method]}).`, true);
    } catch (error) {
      receivables.save.disabled = false;
      salesStatusMessage(receivables.formStatus, error.message);
    }
  });

  receivables.refresh.addEventListener('click', () => {
    receivables.status.textContent = '';
    loadReceivables();
  });

  // ---------- Pessoas: cadastro único (dados, contratos e acesso ao app) ----------
  let peopleRecords = [];
  const peopleById = new Map();
  let selectedPersonId = null;
  let creatingPerson = false;
  let personTab = 'data';

  function formatDocument(value) {
    const digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 11) return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
    if (digits.length === 14) return digits.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
    return digits;
  }

  function plainText(value) {
    return String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR');
  }

  // O contrato de colaborador guarda só personId, cargo e departamento. "party" é lido da Pessoa,
  // não é gravado (não enumerável) e mantém o resto da tela funcionando sem copiar dados.
  function attachParty(contract) {
    Object.defineProperty(contract, 'party', {
      configurable: true,
      enumerable: false,
      get() {
        const person = peopleById.get(contract.personId);
        return {
          name: person ? person.name : 'Pessoa não encontrada',
          document: person ? formatDocument(person.document) : '',
          email: person ? person.email : '',
          phone: person ? person.phone : '',
          birthDate: person && person.birthDate ? person.birthDate : '',
          role: contract.role || '',
          department: contract.department || ''
        };
      }
    });
    return contract;
  }

  async function loadPeople() {
    if (!hasPermission('people')) return;
    try {
      const result = await salesAdminRequest('GET', '?view=people');
      peopleRecords = Array.isArray(result.people) ? result.people : [];
      peopleById.clear();
      peopleRecords.forEach(person => peopleById.set(person.id, person));
    } catch (error) {
      salesStatusMessage(salesApp.personsStatus, error instanceof Error ? error.message : 'Não foi possível carregar as pessoas.');
    }
    fillPersonSelect();
    renderPersons();
    renderSalesEmployees();
    if (selectedPersonId && !salesApp.personDetail.hidden) renderPersonContracts();
  }

  // Lista de pessoas do formulário de contrato (arquivadas só se for a do contrato aberto).
  function fillPersonSelect(selectedId) {
    const select = elements.collaboratorPerson;
    const keep = selectedId !== undefined ? selectedId : select.value;
    select.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Selecione a pessoa';
    select.append(placeholder);
    peopleRecords
      .filter(person => !person.archived || person.id === keep)
      .forEach(person => {
        const option = document.createElement('option');
        option.value = person.id;
        option.textContent = `${person.name} — ${formatDocument(person.document)}`;
        select.append(option);
      });
    select.value = [...select.options].some(option => option.value === keep) ? keep : '';
  }

  function personContracts(personId) {
    return contractRecords.collaborators.filter(contract => contract.personId === personId);
  }

  function personBadge(text, kind = '') {
    const badge = document.createElement('span');
    badge.className = `contract-status ${kind}`.trim();
    badge.textContent = text;
    return badge;
  }

  function personBadges(person) {
    const today = todayDateValue();
    const contracts = personContracts(person.id);
    const hasActive = contracts.some(contract => getContractState(contract, today) === 'active');
    const badges = [];
    if (person.archived) badges.push(personBadge('Arquivada', 'ended'));
    else if (hasActive) badges.push(personBadge('Contrato vigente'));
    else badges.push(personBadge(contracts.length ? 'Sem contrato vigente' : 'Sem contrato', 'scheduled'));
    if (person.access) {
      badges.push(person.access.locked ? personBadge('Acesso bloqueado', 'suspended')
        : person.access.active ? personBadge('Tem acesso ao app') : personBadge('Acesso desativado', 'ended'));
      // Contrato vencido ou encerrado: o acesso nunca é desativado sozinho, então avisamos.
      if (person.access.active && !person.archived && contracts.length && !hasActive) {
        badges.push(personBadge('Acesso ativo sem contrato vigente', 'suspended'));
      }
    }
    return badges;
  }

  function renderPersons() {
    if (!salesApp.personsList) return;
    const query = plainText(salesApp.personsSearch.value).trim();
    const queryDigits = query.replace(/\D/g, '');
    const showArchived = salesApp.personsShowArchived.checked;
    const list = peopleRecords.filter(person => {
      if (person.archived && !showArchived) return false;
      if (!query) return true;
      return plainText(person.name).includes(query) || (queryDigits.length >= 3 && person.document.includes(queryDigits));
    });
    const activeCount = peopleRecords.filter(person => !person.archived).length;
    salesApp.personsCount.textContent = `${activeCount} ${activeCount === 1 ? 'pessoa' : 'pessoas'}`;
    salesApp.personsList.replaceChildren();
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'contract-empty';
      empty.textContent = peopleRecords.length ? 'Nenhuma pessoa encontrada. Limpe a busca ou marque "Mostrar arquivadas".' : 'Nenhuma pessoa cadastrada ainda. Use "Nova pessoa".';
      salesApp.personsList.append(empty);
      return;
    }
    list.forEach(person => {
      const item = document.createElement('div');
      item.className = 'account-user';
      const heading = document.createElement('div');
      heading.className = 'account-user-heading';
      const title = document.createElement('h3');
      title.textContent = person.name;
      const documentLabel = document.createElement('span');
      documentLabel.textContent = formatDocument(person.document);
      const badges = document.createElement('div');
      badges.className = 'person-badges';
      badges.append(...personBadges(person));
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'contract-edit-button';
      open.dataset.personOpen = person.id;
      open.textContent = 'Abrir ficha';
      open.setAttribute('aria-label', `Abrir ficha de ${person.name}`);
      heading.append(title, documentLabel, badges, open);
      item.append(heading);
      salesApp.personsList.append(item);
    });
  }

  function setPersonTab(tab) {
    personTab = tab;
    document.querySelectorAll('[data-person-tab]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.personTab === tab));
    });
    document.querySelectorAll('[data-person-panel]').forEach(panel => {
      panel.hidden = panel.dataset.personPanel !== tab;
    });
    if (tab === 'contracts' && selectedPersonId) {
      setContractCategory('collaborators');
      renderPersonContracts();
    }
    if (tab === 'timesheet') renderPersonTimesheet();
  }

  function showPersonList() {
    if (activeContractCategory === 'collaborators' && !elements.contractFormCard.hidden) closeContractForm();
    selectedPersonId = null;
    creatingPerson = false;
    salesApp.personDetail.hidden = true;
    salesApp.personsListPanel.hidden = false;
    salesApp.personNewButton.hidden = false;
    renderPersons();
  }

  function openPerson(id, tab = 'data') {
    if (activeContractCategory === 'collaborators' && !elements.contractFormCard.hidden) closeContractForm();
    selectedPersonId = id;
    creatingPerson = false;
    salesApp.personsListPanel.hidden = true;
    salesApp.personNewButton.hidden = true;
    salesApp.personDetail.hidden = false;
    salesApp.personActionStatus.textContent = '';
    salesApp.personFormStatus.textContent = '';
    renderPersonDetail();
    setPersonTab(tab);
    document.getElementById('personDetailHeading').focus();
  }

  function openNewPerson() {
    selectedPersonId = null;
    creatingPerson = true;
    salesApp.personsListPanel.hidden = true;
    salesApp.personNewButton.hidden = true;
    salesApp.personDetail.hidden = false;
    salesApp.personActionStatus.textContent = '';
    salesApp.personFormStatus.textContent = '';
    renderPersonDetail();
    setPersonTab('data');
    salesApp.personFields.name.focus();
  }

  function renderPersonDetail() {
    const person = creatingPerson ? null : peopleById.get(selectedPersonId);
    if (!creatingPerson && !person) {
      showPersonList();
      return;
    }
    const fields = salesApp.personFields;
    document.getElementById('personDetailHeading').textContent = person ? person.name : 'Nova pessoa';
    document.getElementById('personDetailSub').textContent = person
      ? `${formatDocument(person.document)}${person.archived ? ' · Arquivada' : ''}`
      : 'Preencha os dados. Depois de salvar você poderá cadastrar contratos e liberar o acesso ao app.';
    if (document.activeElement !== fields.name || !person) {
      fields.name.value = person ? person.name : '';
      fields.document.value = person ? formatDocument(person.document) : '';
      fields.birthDate.value = person && person.birthDate ? person.birthDate : '';
      fields.phone.value = person ? person.phone : '';
      fields.email.value = person ? person.email : '';
    }
    document.querySelector('#personDetailPanel .contract-subtabs').hidden = creatingPerson;
    salesApp.personTabContracts.hidden = creatingPerson;
    salesApp.personTabTimesheet.hidden = creatingPerson;
    salesApp.personTabAccess.hidden = creatingPerson;
    salesApp.personArchiveButton.hidden = creatingPerson;
    salesApp.personDeleteButton.hidden = creatingPerson;
    if (person) {
      salesApp.personArchiveButton.textContent = person.archived ? 'Desarquivar' : 'Arquivar';
      renderPersonAccess(person);
      renderPersonContracts();
      renderPersonTimesheet();
    }
  }

  // Contratos da pessoa: o painel de contratos de colaboradores mora dentro da ficha.
  function renderPersonContracts() {
    const person = peopleById.get(selectedPersonId);
    elements.addCollaboratorContract.disabled = !person || person.archived;
    elements.addCollaboratorContract.title = person && person.archived ? 'Desarquive a pessoa para cadastrar contratos.' : '';
    renderContractRecords();
  }

  function personTimesheetKey(contractId, month) {
    return `${contractId}|${month}`;
  }

  // Folha de ponto da pessoa no mês (somente consulta). Marcar o ponto continua na aba Folha de ponto.
  function renderPersonTimesheet() {
    const body = salesApp.personTimesheetBody;
    body.replaceChildren();
    const person = peopleById.get(selectedPersonId);
    if (!person) return;
    if (!salesApp.personTimesheetMonth.value) salesApp.personTimesheetMonth.value = todayDateValue().slice(0, 7);
    const month = salesApp.personTimesheetMonth.value;
    const note = text => {
      const element = document.createElement('p');
      element.className = 'contract-empty';
      element.textContent = text;
      return element;
    };
    if (!/^\d{4}-\d{2}$/.test(month)) {
      body.append(note('Escolha o mês de referência.'));
      return;
    }
    const contracts = getCollaboratorsForMonth(month).filter(contract => contract.personId === person.id);
    if (!contracts.length) {
      body.append(note(`${person.name} não tem contrato vigente neste mês, então não há folha de ponto.`));
      return;
    }
    const [year, monthNumber] = month.split('-').map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    const statusLabels = { present: 'Presente', absent: 'Ausente', none: 'Sem marcação' };
    contracts.forEach(contract => {
      const section = document.createElement('section');
      section.className = 'person-timesheet';
      const heading = document.createElement('h3');
      heading.textContent = `${contract.role || 'Sem cargo'} · ${contract.natureLabel}`;
      const counts = getPayrollAttendance(contract, month);
      const summary = document.createElement('p');
      summary.className = 'person-timesheet-summary';
      summary.textContent = `Presenças: ${counts.present} · Faltas: ${counts.absent} · Sem marcação: ${counts.unmarked}`;
      const attendance = (monthlyTimesheets.get(personTimesheetKey(contract.id, month)) || { attendance: {} }).attendance;
      const contractEnd = contract.termination?.date || contract.endDate || '9999-12-31';
      const days = document.createElement('div');
      days.className = 'person-ts-days';
      for (let day = 1; day <= lastDay; day += 1) {
        const date = `${month}-${String(day).padStart(2, '0')}`;
        if (date < contract.startDate || date > contractEnd) continue;
        const status = attendance[date] === 'present' || attendance[date] === 'absent' ? attendance[date] : 'none';
        const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'short' }).format(new Date(year, monthNumber - 1, day));
        const tile = document.createElement('div');
        tile.className = `person-ts-day ${status}`;
        const number = document.createElement('strong');
        number.textContent = `${String(day).padStart(2, '0')} · ${weekday.replace('.', '')}`;
        const label = document.createElement('span');
        label.textContent = statusLabels[status];
        tile.append(number, label);
        days.append(tile);
      }
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'button';
      open.dataset.personTimesheetOpen = contract.id;
      open.textContent = 'Abrir na Folha de ponto para marcar';
      section.append(heading, summary, days, open);
      body.append(section);
    });
  }

  function renderPersonAccess(person) {
    const body = salesApp.personAccessBody;
    body.replaceChildren();
    const isAdmin = Boolean(currentUser && currentUser.isAdmin);
    const paragraph = text => {
      const element = document.createElement('p');
      element.className = 'account-notice';
      element.textContent = text;
      return element;
    };
    const access = person.access;
    if (!isAdmin) {
      body.append(paragraph(access
        ? `${person.name} ${access.active ? 'tem acesso ao app de vendas.' : 'tem o acesso ao app desativado.'} Somente administradores gerenciam o acesso.`
        : `${person.name} não tem acesso ao app de vendas. Somente administradores liberam o acesso.`));
      return;
    }
    if (!access) {
      body.append(paragraph(person.archived
        ? 'Esta pessoa está arquivada. Desarquive antes de liberar o acesso ao app.'
        : 'Esta pessoa ainda não tem acesso ao app de vendas. No app ela aparece pelo primeiro nome (com a inicial do sobrenome se houver outro igual).'));
      if (person.archived) return;
      const form = document.createElement('form');
      form.className = 'account-form';
      form.noValidate = true;
      const label = document.createElement('label');
      label.className = 'account-field';
      label.htmlFor = 'personAccessPin';
      label.append('PIN (4 a 6 números)');
      const input = document.createElement('input');
      input.id = 'personAccessPin';
      input.type = 'text';
      input.inputMode = 'numeric';
      input.maxLength = 6;
      input.autocomplete = 'off';
      label.append(input);
      const hint = paragraph('Anote o PIN e entregue à pessoa. Por segurança, ele não fica visível depois.');
      const status = document.createElement('p');
      status.className = 'account-status';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      const submit = document.createElement('button');
      submit.type = 'submit';
      submit.className = 'button button-primary';
      submit.textContent = 'Liberar acesso';
      const wrap = document.createElement('div');
      wrap.append(submit);
      form.append(label, hint, status, wrap);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const pin = input.value.trim();
        if (!/^\d{4,6}$/.test(pin)) {
          salesStatusMessage(status, 'O PIN deve ter de 4 a 6 números.');
          input.focus();
          return;
        }
        submit.disabled = true;
        try {
          await salesAdminRequest('POST', '', { action: 'grantAccess', personId: person.id, pin });
          await loadPeople();
          renderPersonDetail();
          salesStatusMessage(salesApp.personActionStatus, `Acesso liberado para ${person.name}. Já pode entrar no app com o PIN informado.`, true);
        } catch (error) {
          submit.disabled = false;
          salesStatusMessage(status, error instanceof Error ? error.message : 'Não foi possível liberar o acesso.');
        }
      });
      body.append(form);
      return;
    }
    const state = document.createElement('p');
    state.className = 'person-access-state';
    state.append(access.locked ? personBadge('Bloqueado por PIN errado: redefina o PIN para liberar', 'suspended') : access.active ? personBadge('Ativo') : personBadge('Desativado', 'ended'));
    body.append(state);
    body.append(paragraph(`No app aparece como "${access.displayName}". O nome vem do cadastro da pessoa: se outra pessoa com acesso tiver o mesmo primeiro nome, o app mostra a inicial do sobrenome.`));
    const actions = document.createElement('div');
    actions.className = 'account-user-actions';
    [['Redefinir PIN', 'pin', false], [access.active ? 'Desativar acesso' : 'Reativar acesso', 'toggle', false]].forEach(([label, action]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'contract-edit-button';
      button.dataset.accessAction = action;
      button.dataset.accessPerson = person.id;
      button.textContent = label;
      button.disabled = action === 'toggle' && person.archived && !access.active;
      actions.append(button);
    });
    body.append(actions);
  }

  // Ações de acesso (PIN, ativar/desativar) usadas pela ficha e pela tela "Acessos ao app".
  async function runAccessAction(personId, action, button, statusElement) {
    const person = peopleById.get(personId);
    if (!person || !person.access) return;
    let payload;
    let success;
    if (action === 'pin') {
      const pin = await askEmployeeValue({
        title: 'Redefinir PIN',
        description: person.name,
        label: 'Novo PIN (4 a 6 números)',
        submitLabel: 'Redefinir PIN',
        inputMode: 'numeric',
        maxLength: 6,
        validate: value => /^\d{4,6}$/.test(value) ? '' : 'O PIN deve ter de 4 a 6 números.'
      });
      if (pin === null) return;
      payload = { action: 'updateAccess', id: person.access.id, pin };
      success = `PIN de ${person.name} redefinido. A pessoa precisará entrar de novo no app.`;
    } else {
      const deactivating = person.access.active;
      if (deactivating && !window.confirm(`Desativar o acesso de ${person.name}? Sai do app na hora e não consegue mais entrar.`)) return;
      payload = { action: 'updateAccess', id: person.access.id, active: !deactivating };
      success = deactivating ? `Acesso de ${person.name} desativado.` : `Acesso de ${person.name} reativado.`;
    }
    button.disabled = true;
    try {
      await salesAdminRequest('POST', '', payload);
      await loadPeople();
      if (!salesApp.personDetail.hidden) renderPersonDetail();
      salesStatusMessage(statusElement, success, true);
    } catch (error) {
      button.disabled = false;
      salesStatusMessage(statusElement, error instanceof Error ? error.message : 'Não foi possível concluir a operação.');
    }
  }

  async function loadSalesEmployees() {
    await loadPeople();
  }

  // Tela "Acessos ao app": só consulta e manutenção. O cadastro do acesso é feito na ficha da pessoa.
  function renderSalesEmployees() {
    if (!salesApp.employeeList) return;
    const withAccess = peopleRecords.filter(person => person.access);
    const active = withAccess.filter(person => person.access.active).length;
    const locked = withAccess.filter(person => person.access.active && person.access.locked).length;
    salesApp.employeeCount.textContent = `${active} ${active === 1 ? 'ativo' : 'ativos'}${locked ? ` (${locked} bloqueado${locked === 1 ? '' : 's'})` : ''}`;
    salesApp.employeeList.replaceChildren();
    if (!withAccess.length) {
      const empty = document.createElement('p');
      empty.className = 'contract-empty';
      empty.textContent = 'Nenhuma pessoa tem acesso ao app ainda.';
      salesApp.employeeList.append(empty);
      return;
    }
    withAccess.forEach(person => {
      const item = document.createElement('div');
      item.className = 'account-user';
      const heading = document.createElement('div');
      heading.className = 'account-user-heading';
      const title = document.createElement('h3');
      title.textContent = person.access.displayName;
      const full = document.createElement('span');
      full.textContent = person.name;
      const state = personBadge(
        person.access.locked ? 'Bloqueado (PIN errado)' : person.access.active ? 'Ativo' : 'Desativado',
        person.access.locked ? 'suspended' : person.access.active ? '' : 'ended'
      );
      const actions = document.createElement('div');
      actions.className = 'account-user-actions';
      [['Redefinir PIN', 'pin'], [person.access.active ? 'Desativar' : 'Reativar', 'toggle'], ['Abrir ficha', 'open']].forEach(([label, action]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'contract-edit-button';
        button.dataset.employeeAction = action;
        button.dataset.personId = person.id;
        button.textContent = label;
        button.setAttribute('aria-label', action === 'toggle' ? `${label} acesso de ${person.name}` : `${label} de ${person.name}`);
        actions.append(button);
      });
      heading.append(title, full, state, actions);
      item.append(heading);
      salesApp.employeeList.append(item);
    });
  }

  document.getElementById('employeeDialogForm').addEventListener('submit', event => event.preventDefault());

  // Janela para pedir um valor (novo PIN ou novo nome). Resolve com o texto aparado ou null se cancelar.
  function askEmployeeValue({ title, description, label, submitLabel, value = '', inputMode = 'text', maxLength, validate }) {
    const dialog = document.getElementById('employeeDialog');
    const form = document.getElementById('employeeDialogForm');
    const input = document.getElementById('employeeDialogInput');
    const status = document.getElementById('employeeDialogStatus');
    document.getElementById('employeeDialogHeading').textContent = title;
    document.getElementById('employeeDialogDescription').textContent = description;
    document.getElementById('employeeDialogLabel').textContent = label;
    document.getElementById('employeeDialogSubmit').textContent = submitLabel;
    input.value = value;
    input.inputMode = inputMode;
    input.maxLength = maxLength;
    status.textContent = '';
    return new Promise(resolve => {
      const finish = result => {
        form.removeEventListener('submit', onSubmit);
        dialog.removeEventListener('close', onClose);
        document.getElementById('employeeDialogCancel').removeEventListener('click', onCancel);
        if (dialog.open) dialog.close();
        resolve(result);
      };
      const onSubmit = event => {
        event.preventDefault();
        const text = input.value.trim();
        const problem = validate(text);
        if (problem) {
          status.textContent = problem;
          input.focus();
          return;
        }
        finish(text);
      };
      const onClose = () => finish(null);
      const onCancel = () => finish(null);
      form.addEventListener('submit', onSubmit);
      dialog.addEventListener('close', onClose);
      document.getElementById('employeeDialogCancel').addEventListener('click', onCancel);
      dialog.showModal();
      input.focus();
      input.select();
    });
  }

  salesApp.employeeList.addEventListener('click', event => {
    const button = event.target.closest('[data-employee-action]');
    if (!button) return;
    const action = button.dataset.employeeAction;
    if (action === 'open') {
      showPersons();
      openPerson(button.dataset.personId, 'access');
      return;
    }
    runAccessAction(button.dataset.personId, action, button, salesApp.employeeStatus);
  });

  document.getElementById('appAccessGoPersons').addEventListener('click', showPersons);

  salesApp.personsList.addEventListener('click', event => {
    const button = event.target.closest('[data-person-open]');
    if (button) openPerson(button.dataset.personOpen);
  });
  salesApp.personsSearch.addEventListener('input', renderPersons);
  salesApp.personsShowArchived.addEventListener('change', renderPersons);
  salesApp.personNewButton.addEventListener('click', openNewPerson);
  document.getElementById('personBackButton').addEventListener('click', showPersonList);
  document.querySelectorAll('[data-person-tab]').forEach(button => {
    button.addEventListener('click', () => setPersonTab(button.dataset.personTab));
  });

  salesApp.personAccessBody.addEventListener('click', event => {
    const button = event.target.closest('[data-access-action]');
    if (button) runAccessAction(button.dataset.accessPerson, button.dataset.accessAction, button, salesApp.personActionStatus);
  });

  salesApp.personTimesheetMonth.addEventListener('change', renderPersonTimesheet);
  salesApp.personTimesheetBody.addEventListener('click', event => {
    const button = event.target.closest('[data-person-timesheet-open]');
    if (!button) return;
    const month = salesApp.personTimesheetMonth.value;
    showPlaceholder('timesheet');
    elements.timesheetMonth.value = month;
    renderTimesheetPage();
    elements.timesheetEmployee.value = button.dataset.personTimesheetOpen;
    elements.timesheetEmployee.dispatchEvent(new Event('change'));
  });

  salesApp.personForm.addEventListener('submit', async event => {
    event.preventDefault();
    const fields = salesApp.personFields;
    const name = fields.name.value.trim();
    const documentDigits = fields.document.value.replace(/\D/g, '');
    if (name.length < 2) {
      salesStatusMessage(salesApp.personFormStatus, 'Informe o nome completo da pessoa.');
      fields.name.focus();
      return;
    }
    if ((documentDigits.length !== 11 && documentDigits.length !== 14) || /^(\d)\1+$/.test(documentDigits)) {
      salesStatusMessage(salesApp.personFormStatus, 'Informe um CPF (11 números) ou CNPJ (14 números).');
      fields.document.focus();
      return;
    }
    const payload = {
      name,
      document: documentDigits,
      birthDate: fields.birthDate.value || null,
      phone: fields.phone.value.trim(),
      email: fields.email.value.trim()
    };
    salesApp.personSaveButton.disabled = true;
    try {
      const result = await salesAdminRequest('POST', '', creatingPerson
        ? { action: 'createPerson', ...payload }
        : { action: 'updatePerson', id: selectedPersonId, ...payload });
      await loadPeople();
      if (creatingPerson) {
        openPerson(result.person.id);
        salesStatusMessage(salesApp.personActionStatus, `${name} cadastrada. Agora você pode cadastrar contratos e liberar o acesso ao app.`, true);
      } else {
        renderPersonDetail();
        salesApp.personActionStatus.textContent = '';
        salesStatusMessage(salesApp.personFormStatus, 'Dados salvos.', true);
      }
    } catch (error) {
      salesStatusMessage(salesApp.personFormStatus, error instanceof Error ? error.message : 'Não foi possível salvar.');
    } finally {
      salesApp.personSaveButton.disabled = false;
    }
  });

  salesApp.personArchiveButton.addEventListener('click', async () => {
    const person = peopleById.get(selectedPersonId);
    if (!person) return;
    const archiving = !person.archived;
    if (archiving && !window.confirm(`Arquivar ${person.name}? Ela some das listas e perde o acesso ao app. Contratos, ponto, pagamentos e vendas continuam guardados.`)) return;
    salesApp.personArchiveButton.disabled = true;
    try {
      await salesAdminRequest('POST', '', { action: archiving ? 'archivePerson' : 'unarchivePerson', id: person.id });
      await loadPeople();
      renderPersonDetail();
      salesStatusMessage(salesApp.personActionStatus, archiving ? `${person.name} foi arquivada.` : `${person.name} foi desarquivada. O acesso ao app continua desativado até o administrador reativar.`, true);
    } catch (error) {
      salesStatusMessage(salesApp.personActionStatus, error instanceof Error ? error.message : 'Não foi possível concluir a operação.');
    } finally {
      salesApp.personArchiveButton.disabled = false;
    }
  });

  salesApp.personDeleteButton.addEventListener('click', async () => {
    const person = peopleById.get(selectedPersonId);
    if (!person) return;
    if (!window.confirm(`Excluir ${person.name} definitivamente? Isso não pode ser desfeito. Só é possível para cadastro sem contratos e sem vendas.`)) return;
    salesApp.personDeleteButton.disabled = true;
    try {
      await salesAdminRequest('POST', '', { action: 'deletePerson', id: person.id });
      await loadPeople();
      showPersonList();
      salesStatusMessage(salesApp.personsStatus, `${person.name} foi excluída.`, true);
    } catch (error) {
      salesStatusMessage(salesApp.personActionStatus, error instanceof Error ? error.message : 'Não foi possível excluir.');
    } finally {
      salesApp.personDeleteButton.disabled = false;
    }
  });

  salesApp.summaryTab.addEventListener('click', () => showSales('summary'));
  salesApp.sourcesTab.addEventListener('click', () => showSales('sources'));
  const salesFileInput = document.getElementById('salesFileInput');
  document.getElementById('salesAttachButton').addEventListener('click', () => salesFileInput.click());
  salesFileInput.addEventListener('change', () => {
    const files = [...salesFileInput.files];
    salesFileInput.value = '';
    attachSalesFiles(files);
  });
  document.getElementById('salesRefreshButton').addEventListener('click', () => {
    loadAppSheet();
    if (salesView === 'closing') loadSalesClosing();
    loadPendingClosings();
  });
  document.getElementById('salesSourcesList').addEventListener('click', event => {
    const button = event.target.closest('[data-remove-source]');
    if (button) removeSalesSource(button.dataset.removeSource);
  });

  // ---------- Contas a pagar (tela própria; o sino mostra só o que pede atenção) ----------
  const BILL_COLUMNS_BASE = 'id, title, amount, due_date, paid_at, paid_on, paid_amount';
  // Sem a migração das séries, as colunas series_id/occurrence não existem: o painel volta às colunas básicas.
  const BILL_COLUMNS_SERIES = `${BILL_COLUMNS_BASE}, series_id, occurrence`;
  // Sem a migração da folha (20261214120000_payroll_close.sql), as colunas de fechamento não existem.
  const BILL_COLUMNS_PAYROLL = `${BILL_COLUMNS_SERIES}, kind, payroll_contract_id, payroll_month, payroll_part`;
  let BILL_COLUMNS = BILL_COLUMNS_PAYROLL;
  let payrollCloseAvailable = true;
  const SERIES_COLUMNS = 'id, title, amount, rule, starts_on, ends_on, max_count, occurrence_offset, last_occurrence, last_due_on, active';
  const billElements = {
    bell: document.getElementById('billsBellButton'),
    badge: document.getElementById('billsBadge'),
    sidebarLink: document.getElementById('sidebarAvisos'),
    sidebarBadge: document.getElementById('sidebarBillsBadge'),
    popover: document.getElementById('billsPopover'),
    close: document.getElementById('billsCloseButton'),
    list: document.getElementById('billsList'),
    summary: document.getElementById('billsSummary'),
    viewAll: document.getElementById('billsViewAllButton')
  };
  const billsPage = {
    page: document.getElementById('billsPage'),
    heading: document.getElementById('billsPageHeading'),
    homeCard: document.getElementById('homeBillsButton'),
    newButton: document.getElementById('billsPageNewButton'),
    error: document.getElementById('billsPageError'),
    kpiDueLabel: document.getElementById('billsKpiDueLabel'),
    kpiDue: document.getElementById('billsKpiDue'),
    kpiDueSub: document.getElementById('billsKpiDueSub'),
    kpiLate: document.getElementById('billsKpiLate'),
    kpiLateSub: document.getElementById('billsKpiLateSub'),
    kpiPaidLabel: document.getElementById('billsKpiPaidLabel'),
    kpiPaid: document.getElementById('billsKpiPaid'),
    kpiPaidSub: document.getElementById('billsKpiPaidSub'),
    editForm: document.getElementById('billEditForm'),
    editHeading: document.getElementById('billEditHeading'),
    editTitle: document.getElementById('billEditTitle'),
    editAmount: document.getElementById('billEditAmount'),
    editDueDate: document.getElementById('billEditDueDate'),
    editPaidOn: document.getElementById('billEditPaidOn'),
    editPaidAmount: document.getElementById('billEditPaidAmount'),
    editPaidFields: Array.from(document.querySelectorAll('#billEditForm [data-paid-field]')),
    editStatus: document.getElementById('billEditStatus'),
    editCancel: document.getElementById('billEditCancel'),
    editSubmit: document.getElementById('billEditSubmit'),
    payForm: document.getElementById('billPayForm'),
    payInfo: document.getElementById('billPayInfo'),
    payDate: document.getElementById('billPayDate'),
    payAmount: document.getElementById('billPayAmount'),
    payStatus: document.getElementById('billPayStatus'),
    payCancel: document.getElementById('billPayCancel'),
    paySubmit: document.getElementById('billPaySubmit'),
    statusFilter: document.getElementById('billsStatusFilter'),
    monthFilter: document.getElementById('billsMonthFilter'),
    search: document.getElementById('billsSearch'),
    listSummary: document.getElementById('billsListSummary'),
    actionStatus: document.getElementById('billsActionStatus'),
    body: document.getElementById('billsTableBody'),
    dueLabel: document.getElementById('billEditDueLabel'),
    repeat: document.getElementById('billRepeat'),
    repeatCustom: document.getElementById('billRepeatCustom'),
    repeatInterval: document.getElementById('billRepeatInterval'),
    repeatUnit: document.getElementById('billRepeatUnit'),
    repeatWeekdaysRow: document.getElementById('billRepeatWeekdaysRow'),
    repeatWeekdays: Array.from(document.querySelectorAll('#billRepeatWeekdays input')),
    repeatMonthRow: document.getElementById('billRepeatMonthRow'),
    repeatMonth: document.getElementById('billRepeatMonth'),
    repeatModes: document.getElementById('billRepeatModes'),
    repeatDay: document.getElementById('billRepeatDay'),
    repeatNth: document.getElementById('billRepeatNth'),
    repeatWeekday: document.getElementById('billRepeatWeekday'),
    repeatBusiness: document.getElementById('billRepeatBusiness'),
    repeatEnd: document.getElementById('billRepeatEnd'),
    repeatEndDate: document.getElementById('billRepeatEndDate'),
    repeatCount: document.getElementById('billRepeatCount'),
    repeatPreview: document.getElementById('billRepeatPreview'),
    listTab: document.getElementById('billsListTab'),
    seriesTab: document.getElementById('billsSeriesTab'),
    listPanel: document.getElementById('billsListPanel'),
    seriesPanel: document.getElementById('billsSeriesPanel'),
    seriesSummary: document.getElementById('billsSeriesSummary'),
    seriesStatus: document.getElementById('billsSeriesStatus'),
    seriesBody: document.getElementById('billsSeriesBody'),
    deleteDialog: document.getElementById('billDeleteDialog'),
    deleteText: document.getElementById('billDeleteText')
  };
  billsPage.repeatField = billsPage.repeat.closest('label');
  let bills = [];
  let billsLoadError = '';
  let billsLoaded = false;
  let editingBillId = null;
  let payingBillId = null;
  let payingValueConfirmed = false;
  let billFocusReturn = null; // { id, action }: botão que abriu o formulário, para devolver o foco.
  let billSeries = [];
  let recurrenceAvailable = true;
  let billsView = 'list';
  const monthShort = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
  const monthLong = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

  function parseIsoDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
  }

  function daysUntil(value) {
    const due = parseIsoDate(value);
    if (!due) return 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.round((due - today) / 86400000);
  }

  function localIsoDate(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function billMonthLabel(key) {
    const [year, month] = key.split('-').map(Number);
    return `${monthLong[month - 1]} de ${year}`;
  }

  function plural(count, singular, pluralText) {
    return `${count} ${count === 1 ? singular : pluralText}`;
  }

  // Aceita "1.840,50", "1840,50", "1840.50", "1,840.50" e "1.840". Vazio = sem valor (null); inválido = NaN.
  // O separador decimal é o último que aparece; o outro só vale como separador de milhar.
  function parseMoneyInput(text) {
    const value = String(text || '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
    if (!value) return null;
    if (!/^\d[\d.,]*$/.test(value) || /[.,]$/.test(value)) return NaN;
    const decimal = Math.max(value.lastIndexOf(','), value.lastIndexOf('.'));
    const separator = decimal >= 0 ? value[decimal] : '';
    let integer = decimal >= 0 ? value.slice(0, decimal) : value;
    let fraction = decimal >= 0 ? value.slice(decimal + 1) : '';
    // Só um separador, repetido ou com 3 dígitos depois de ponto: é milhar ("1.840", "1.840.000").
    if (separator && !/[.,]/.test(integer.replace(new RegExp(`\\${separator}`, 'g'), '')) &&
        (integer.includes(separator) || (separator === '.' && fraction.length === 3))) {
      integer = value.split(separator).join('');
      fraction = '';
      if (!/^\d{1,3}(\d{3})*$/.test(integer) || !value.split(separator).slice(1).every(group => group.length === 3)) return NaN;
    }
    const groups = integer.split(/[.,]/);
    if (groups.length > 1 && (groups[0].length > 3 || groups.slice(1).some(group => group.length !== 3))) return NaN;
    if (fraction.length > 2) return NaN;
    const normalized = `${groups.join('')}${fraction ? `.${fraction}` : ''}`;
    const amount = Number(normalized);
    return Number.isFinite(amount) && amount < 10000000000 ? Math.round(amount * 100) / 100 : NaN;
  }

  function formatMoneyInput(amount) {
    return amount === null || amount === undefined ? '' : Number(amount).toFixed(2).replace('.', ',');
  }

  function formatBillAmount(amount) {
    return amount === null || amount === undefined ? '—' : money.format(Number(amount));
  }

  const billPaidAmount = ExpensesCore.billPaidAmount;

  // ---------- Recorrência: regras, dias úteis e feriados ----------
  // Regra (bill_series.rule):
  //   { unit: 'day' | 'week' | 'month' | 'year', interval: N,
  //     weekdays: [0-6]                       (week; 0 = domingo)
  //     month: 1-12                           (year)
  //     mode: 'day' | 'last' | 'weekday' | 'business'   (month e year)
  //     day: 1-31 (mode day), nth: 1-5 e weekday: 0-6 (mode weekday; nth 5 = último), business: 1-23 (mode business) }
  const WEEKDAY_NAMES = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  const WEEKDAY_PLURAL = ['domingos', 'segundas', 'terças', 'quartas', 'quintas', 'sextas', 'sábados'];
  const NTH_LABELS = ['', '1ª', '2ª', '3ª', '4ª', 'última'];
  const NTH_LABELS_MASC = ['', '1º', '2º', '3º', '4º', 'último'];
  const masculineWeekday = weekday => weekday === 0 || weekday === 6; // domingo e sábado
  const holidayCache = new Map();

  function addDays(date, days) {
    const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
    return next;
  }

  function daysInMonth(year, monthIndex) {
    return new Date(year, monthIndex + 1, 0).getDate();
  }

  // Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher).
  function easterSunday(year) {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  }

  // Feriados nacionais (fixos e móveis) e de São Paulo (capital e estado).
  function holidaysOf(year) {
    if (holidayCache.has(year)) return holidayCache.get(year);
    const fixed = ['01-01', '01-25', '04-21', '05-01', '07-09', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'];
    const easter = easterSunday(year);
    const mobile = [-48, -47, -2, 60].map(offset => localIsoDate(addDays(easter, offset))); // Carnaval (2), Sexta-feira Santa, Corpus Christi
    const set = new Set([...fixed.map(day => `${year}-${day}`), ...mobile]);
    holidayCache.set(year, set);
    return set;
  }

  function isBusinessDay(date) {
    const weekday = date.getDay();
    return weekday !== 0 && weekday !== 6 && !holidaysOf(date.getFullYear()).has(localIsoDate(date));
  }

  // Data dentro do mês conforme o modo da regra. Dia que não existe vai para o último dia do mês.
  function dateInMonth(rule, year, monthIndex) {
    const last = daysInMonth(year, monthIndex);
    if (rule.mode === 'last') return new Date(year, monthIndex, last);
    if (rule.mode === 'weekday') {
      if (rule.nth >= 5) {
        const end = new Date(year, monthIndex, last);
        return addDays(end, -((end.getDay() - rule.weekday + 7) % 7));
      }
      const first = new Date(year, monthIndex, 1);
      return addDays(first, ((rule.weekday - first.getDay() + 7) % 7) + (rule.nth - 1) * 7);
    }
    if (rule.mode === 'business') {
      let count = 0;
      let lastBusiness = null;
      for (let day = 1; day <= last; day += 1) {
        const date = new Date(year, monthIndex, day);
        if (!isBusinessDay(date)) continue;
        count += 1;
        lastBusiness = date;
        if (count === rule.business) return date;
      }
      return lastBusiness; // pediu um dia útil além dos que o mês tem: fica no último dia útil
    }
    return new Date(year, monthIndex, Math.min(rule.day || 1, last));
  }

  // Datas da regra a partir de startsOn (inclusive), em ordem. Se o primeiro período (semana, mês ou ano
  // de startsOn) não tem data a partir de startsOn, a contagem começa no período seguinte, e o intervalo
  // vale dali em diante. Limite de segurança contra laços longos.
  function* ruleDates(rule, startsOn) {
    const start = parseIsoDate(startsOn);
    if (!start) return;
    const interval = Math.max(1, Math.floor(rule.interval || 1));
    if (rule.unit === 'day') {
      for (let period = 0; period < 5000; period += 1) yield addDays(start, period * interval);
      return;
    }
    const weekdays = [...new Set(rule.weekdays && rule.weekdays.length ? rule.weekdays : [start.getDay()])].sort((a, b) => a - b);
    const datesOf = index => {
      if (rule.unit === 'week') {
        const weekStart = addDays(start, -start.getDay() + index * 7);
        return weekdays.map(weekday => addDays(weekStart, weekday));
      }
      if (rule.unit === 'year') return [dateInMonth(rule, start.getFullYear() + index, (rule.month || start.getMonth() + 1) - 1)];
      return [dateInMonth(rule, start.getFullYear(), start.getMonth() + index)]; // mês "corrido": o Date ajusta o ano
    };
    const shift = datesOf(0).some(date => date >= start) ? 0 : 1;
    for (let period = 0; period < 5000; period += 1) {
      for (const date of datesOf(shift + period * interval)) {
        if (date >= start) yield date;
      }
    }
  }

  // Vencimento da ocorrência número `occurrence` da série (contando a partir de occurrence_offset).
  function seriesOccurrenceDate(series, occurrence) {
    const index = occurrence - (series.occurrence_offset || 0);
    if (index < 1) return null;
    let count = 0;
    for (const date of ruleDates(series.rule, series.starts_on)) {
      count += 1;
      if (count === index) return localIsoDate(date);
    }
    return null;
  }

  function seriesAllows(series, occurrence, dueDate) {
    if (!series.active) return false;
    if (series.max_count && occurrence > series.max_count) return false;
    return !(series.ends_on && dueDate > series.ends_on);
  }

  function describeRule(rule) {
    const n = Math.max(1, Math.floor(rule.interval || 1));
    const every = (singular, pluralText, feminine) => n === 1 ? `${feminine ? 'Toda' : 'Todo'} ${singular}` : `A cada ${n} ${pluralText}`;
    const monthPart = () => {
      if (rule.mode === 'last') return 'no último dia';
      if (rule.mode === 'weekday') {
        const masc = masculineWeekday(Number(rule.weekday));
        return `${masc ? 'no' : 'na'} ${(masc ? NTH_LABELS_MASC : NTH_LABELS)[Math.min(5, rule.nth)]} ${WEEKDAY_NAMES[rule.weekday]}`;
      }
      if (rule.mode === 'business') return `no ${rule.business}º dia útil`;
      return `no dia ${rule.day}`;
    };
    if (rule.unit === 'day') return n === 1 ? 'Todo dia' : `A cada ${n} dias`;
    if (rule.unit === 'week') {
      const days = [...new Set(rule.weekdays || [])].sort((a, b) => a - b).map(day => WEEKDAY_PLURAL[day]);
      const list = days.length > 1 ? `${days.slice(0, -1).join(', ')} e ${days[days.length - 1]}` : days[0] || '';
      return `${every('semana', 'semanas', true)}${list ? ` (${list})` : ''}`;
    }
    if (rule.unit === 'month') return `${every('mês', 'meses')} ${monthPart()}`;
    const month = monthLong[(rule.month || 1) - 1];
    if (rule.mode === 'day') return `${every('ano', 'anos')} em ${Math.min(rule.day, new Date(2024, rule.month || 1, 0).getDate())} de ${month}`;
    return `${every('ano', 'anos')} em ${month}, ${monthPart()}`;
  }

  function describeSeriesEnd(series) {
    if (!series.active) return series.last_due_on ? `Repetição parada (última conta em ${formatIsoDate(series.last_due_on)})` : 'Repetição parada';
    if (series.max_count) return `${plural(series.max_count, 'vez', 'vezes')} (${series.last_occurrence} de ${series.max_count})`;
    if (series.ends_on) return `Até ${formatIsoDate(series.ends_on)}`;
    return 'Sem data para terminar';
  }

  function seriesById(id) {
    return billSeries.find(series => series.id === id) || null;
  }

  function latestSeriesBill(series) {
    return bills
      .filter(bill => bill.series_id === series.id)
      .reduce((latest, bill) => (!latest || bill.occurrence > latest.occurrence ? bill : latest), null);
  }

  // Valor das próximas contas: o da conta mais recente da série (pode ter sido corrigido), ou o da série.
  function seriesAmount(series) {
    const latest = latestSeriesBill(series);
    return latest ? latest.amount : series.amount;
  }

  // Próximas ocorrências que ainda não viraram conta.
  function* seriesUpcoming(series) {
    if (!series.active) return;
    let count = 0;
    for (const date of ruleDates(series.rule, series.starts_on)) {
      count += 1;
      const occurrence = (series.occurrence_offset || 0) + count;
      if (occurrence <= series.last_occurrence) continue;
      const due = localIsoDate(date);
      if (!seriesAllows(series, occurrence, due)) return;
      yield { occurrence, due };
    }
  }

  function nextUpcoming(series) {
    for (const item of seriesUpcoming(series)) return item;
    return null;
  }

  // Contas previstas de um mês: calculadas pelas regras, ainda não criadas. Não podem ser pagas.
  function forecastBills(month) {
    if (!month || !recurrenceAvailable) return [];
    const list = [];
    billSeries.forEach(series => {
      for (const item of seriesUpcoming(series)) {
        const key = item.due.slice(0, 7);
        if (key > month) break;
        if (key === month) {
          list.push({
            id: `prevista-${series.id}-${item.occurrence}`, forecast: true, series_id: series.id, occurrence: item.occurrence,
            title: series.title, amount: seriesAmount(series), due_date: item.due, paid_at: null
          });
        }
      }
    });
    return list;
  }

  // Cria a próxima conta de cada série quando a atual é paga ou vence (o que vier primeiro).
  // Se o painel ficou fechado por um tempo, cria as que faltam em sequência. Devolve true se outra
  // pessoa criou alguma conta no meio do caminho (aí é preciso recarregar).
  async function ensureSeriesOccurrences() {
    if (!recurrenceAvailable) return false;
    let needsReload = false;
    for (const series of billSeries) {
      for (let guard = 0; guard < 60 && series.active; guard += 1) {
        const last = series.last_occurrence;
        if (last > 0) {
          const lastBill = bills.find(bill => bill.series_id === series.id && bill.occurrence === last);
          const ready = lastBill
            ? Boolean(lastBill.paid_at) || daysUntil(lastBill.due_date) < 0
            : !series.last_due_on || daysUntil(series.last_due_on) < 0;
          if (!ready) break;
        }
        const occurrence = last + 1;
        const due = seriesOccurrenceDate(series, occurrence);
        if (!due || !seriesAllows(series, occurrence, due)) break;
        const { data, error } = await supabaseClient.rpc('create_bill_occurrence', {
          p_series_id: series.id, p_occurrence: occurrence, p_due_date: due
        });
        if (error) {
          console.error('Contas a pagar: falha ao criar a próxima conta da série', error);
          break;
        }
        if (!data || !data.id) {
          needsReload = true;
          break;
        }
        bills.push(data);
        series.last_occurrence = occurrence;
        series.last_due_on = due;
      }
    }
    return needsReload;
  }

  function billStatus(bill) {
    if (bill.forecast) return { text: 'Prevista', tone: 'forecast' };
    if (bill.paid_at) return { text: 'Paga', tone: 'paid' };
    const days = daysUntil(bill.due_date);
    if (days < 0) return { text: days === -1 ? 'Venceu ontem' : `Vencida há ${-days} dias`, tone: 'late' };
    if (days === 0) return { text: 'Vence hoje', tone: 'today' };
    if (days === 1) return { text: 'Vence amanhã', tone: 'soon' };
    return { text: `Vence em ${days} dias`, tone: days <= 7 ? 'soon' : 'later' };
  }

  // Regra da série no formato do Google Agenda (RRULE), a partir do vencimento desta conta.
  // Devolve null quando não dá para repetir lá: regra por dia útil (o Google não conhece feriados)
  // ou quando esta é a última conta da série.
  const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  function seriesRRule(series, bill) {
    const rule = series && series.active ? series.rule : null;
    if (!rule || rule.mode === 'business') return null;
    // Dia 29, 30 ou 31: no mês que não tem esse dia, vale o último (como no painel).
    const monthDay = day => day >= 29
      ? `BYMONTHDAY=${Array.from({ length: day - 27 }, (_, index) => 28 + index).join(',')};BYSETPOS=-1`
      : `BYMONTHDAY=${day}`;
    const interval = Math.max(1, Math.floor(rule.interval || 1));
    const parts = [`FREQ=${{ day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }[rule.unit]}`];
    if (interval > 1) parts.push(`INTERVAL=${interval}`);
    if (rule.unit === 'week') {
      const days = [...new Set(rule.weekdays && rule.weekdays.length ? rule.weekdays : [parseIsoDate(bill.due_date).getDay()])].sort((a, b) => a - b);
      parts.push('WKST=SU', `BYDAY=${days.map(day => RRULE_DAYS[day]).join(',')}`);
    }
    if (rule.unit === 'year') parts.push(`BYMONTH=${rule.month}`);
    if (rule.unit === 'month' || rule.unit === 'year') {
      if (rule.mode === 'last') parts.push('BYMONTHDAY=-1');
      else if (rule.mode === 'weekday') parts.push(`BYDAY=${rule.nth >= 5 ? -1 : rule.nth}${RRULE_DAYS[rule.weekday]}`);
      else parts.push(monthDay(rule.day));
    }
    if (series.max_count && bill.occurrence) {
      const left = series.max_count - bill.occurrence + 1;
      if (left <= 1) return null;
      parts.push(`COUNT=${left}`);
    } else if (series.ends_on) {
      if (series.ends_on <= bill.due_date) return null;
      parts.push(`UNTIL=${series.ends_on.replace(/-/g, '')}`);
    }
    return `RRULE:${parts.join(';')}`;
  }

  function googleCalendarUrl(bill) {
    const due = parseIsoDate(bill.due_date);
    const next = new Date(due);
    next.setDate(next.getDate() + 1);
    const compact = date => `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
    const series = bill.series_id ? seriesById(bill.series_id) : null;
    const recur = seriesRRule(series, bill);
    const details = [
      bill.amount !== null && bill.amount !== undefined ? `Valor: ${money.format(Number(bill.amount))}` : '',
      recur ? `Repete: ${describeRule(series.rule).toLocaleLowerCase('pt-BR')}. Confira o valor no painel a cada mês.` : '',
      series && series.active && series.rule.mode === 'business'
        ? 'Esta conta vence por dia útil, e o Google Agenda não conhece os feriados: adicione o lembrete de cada conta quando ela aparecer no painel.'
        : '',
      'Aviso criado no Painel Gelo BB.'
    ].filter(Boolean).join('\n');
    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: `Pagar: ${bill.title}`,
      dates: `${compact(due)}/${compact(next)}`,
      details
    });
    if (recur) params.set('recur', recur);
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  function calendarLink(bill, className) {
    const link = document.createElement('a');
    link.className = className;
    link.href = googleCalendarUrl(bill);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Agenda';
    const repeats = Boolean(seriesRRule(bill.series_id ? seriesById(bill.series_id) : null, bill));
    link.title = repeats ? 'Adicionar à Google Agenda (evento que se repete)' : 'Adicionar à Google Agenda';
    link.setAttribute('aria-label', `${link.title}, abre em nova aba: ${bill.title}`);
    return link;
  }

  function needsAttention(bill) {
    return !bill.paid_at && daysUntil(bill.due_date) <= 7;
  }

  function renderBillsBadges() {
    const attention = billsLoadError ? 0 : bills.filter(needsAttention).length;
    [billElements.badge, billElements.sidebarBadge].forEach(badge => {
      badge.hidden = attention === 0;
      badge.textContent = String(attention);
    });
    billElements.bell.setAttribute('aria-label', attention
      ? `Avisos de contas, ${attention} ${attention === 1 ? 'precisa' : 'precisam'} de atenção`
      : 'Avisos de contas');
    renderCashflowAlerts();
  }

  // Sino: só vencidas e as que vencem nos próximos 7 dias.
  function renderBellList() {
    const pending = bills.filter(bill => !bill.paid_at).length;
    billElements.summary.textContent = billsLoadError
      ? ''
      : pending === 0 ? 'Nenhuma conta pendente.' : `${plural(pending, 'conta pendente', 'contas pendentes')} no total`;
    billElements.list.replaceChildren();
    const empty = text => {
      const item = document.createElement('li');
      item.className = 'bills-empty';
      item.textContent = text;
      billElements.list.append(item);
    };
    if (billsLoadError) return empty(billsLoadError);
    const visible = bills.filter(needsAttention).sort((a, b) => a.due_date.localeCompare(b.due_date));
    if (visible.length === 0) return empty('Nenhuma conta pede atenção agora.');
    visible.forEach(bill => {
      const status = billStatus(bill);
      const due = parseIsoDate(bill.due_date);
      const item = document.createElement('li');
      item.className = `bills-item tone-${status.tone}`;

      const dateTile = document.createElement('span');
      dateTile.className = 'bills-date';
      const day = document.createElement('strong');
      day.textContent = String(due.getDate()).padStart(2, '0');
      const month = document.createElement('span');
      month.textContent = monthShort[due.getMonth()];
      dateTile.append(day, month);

      const text = document.createElement('span');
      text.className = 'bills-text';
      const title = document.createElement('span');
      title.className = 'bills-title';
      title.textContent = bill.title;
      const meta = document.createElement('span');
      meta.className = 'bills-meta';
      const statusText = document.createElement('strong');
      statusText.textContent = status.text;
      meta.append(statusText);
      if (bill.amount !== null && bill.amount !== undefined) meta.append(` · ${money.format(Number(bill.amount))}`);
      text.append(title, meta);

      const actions = document.createElement('span');
      actions.className = 'bills-actions';
      const paidButton = document.createElement('button');
      paidButton.type = 'button';
      paidButton.className = 'bills-paid-button';
      paidButton.dataset.billPay = bill.id;
      paidButton.textContent = 'Paga';
      paidButton.setAttribute('aria-label', `Registrar pagamento: ${bill.title}`);
      actions.append(paidButton, calendarLink(bill, 'bills-calendar-link'));

      item.append(dateTile, text, actions);
      billElements.list.append(item);
    });
  }

  function setKpi(label, value, sub, labelText, valueText, subText) {
    if (label) label.textContent = labelText;
    value.textContent = valueText;
    sub.textContent = subText;
  }

  function withMissingValues(text, missing) {
    return missing ? `${text} · ${plural(missing, 'sem valor', 'sem valor')}` : text;
  }

  function renderBillsKpis() {
    const currentMonth = localIsoDate().slice(0, 7);
    const month = billsPage.monthFilter.value || currentMonth;
    const isCurrent = month === currentMonth;
    billsPage.kpiDueLabel.textContent = isCurrent ? 'A vencer neste mês' : `A vencer em ${billMonthLabel(month)}`;
    billsPage.kpiPaidLabel.textContent = isCurrent ? 'Pagas neste mês' : `Pagas em ${billMonthLabel(month)}`;
    if (billsLoadError) {
      [billsPage.kpiDue, billsPage.kpiLate, billsPage.kpiPaid].forEach(node => { node.textContent = '—'; });
      [billsPage.kpiDueSub, billsPage.kpiLateSub, billsPage.kpiPaidSub].forEach(node => { node.textContent = 'Sem dados'; });
      return;
    }
    const sum = list => list.reduce((total, value) => total + (value === null || value === undefined ? 0 : Number(value)), 0);

    // Só as que ainda não venceram: as vencidas têm card próprio e não entram duas vezes.
    // Previstas (séries ainda sem conta criada) entram quando o mês é filtrado.
    const forecasts = billsPage.monthFilter.value ? forecastBills(month).filter(bill => daysUntil(bill.due_date) >= 0) : [];
    const due = bills.filter(bill => !bill.paid_at && bill.due_date.slice(0, 7) === month && daysUntil(bill.due_date) >= 0).concat(forecasts);
    const dueText = due.length ? plural(due.length, 'conta a vencer', 'contas a vencer') : 'Nenhuma conta a vencer';
    setKpi(billsPage.kpiDueLabel, billsPage.kpiDue, billsPage.kpiDueSub,
      isCurrent ? 'A vencer neste mês' : `A vencer em ${billMonthLabel(month)}`,
      money.format(sum(due.map(bill => bill.amount))),
      withMissingValues(forecasts.length ? `${dueText} (${plural(forecasts.length, 'prevista', 'previstas')})` : dueText,
        due.filter(bill => bill.amount === null || bill.amount === undefined).length));

    const late = bills.filter(bill => !bill.paid_at && daysUntil(bill.due_date) < 0);
    const oldest = late.reduce((min, bill) => Math.min(min, daysUntil(bill.due_date)), 0);
    setKpi(null, billsPage.kpiLate, billsPage.kpiLateSub, '',
      money.format(sum(late.map(bill => bill.amount))),
      late.length
        ? withMissingValues(`${plural(late.length, 'conta', 'contas')} · a mais antiga há ${plural(-oldest, 'dia', 'dias')}`,
          late.filter(bill => bill.amount === null || bill.amount === undefined).length)
        : 'Nenhuma conta vencida');
    billsPage.kpiLate.closest('.kpi').classList.toggle('has-late', late.length > 0);

    const paid = bills.filter(bill => bill.paid_at && (bill.paid_on || '').slice(0, 7) === month);
    setKpi(billsPage.kpiPaidLabel, billsPage.kpiPaid, billsPage.kpiPaidSub,
      isCurrent ? 'Pagas neste mês' : `Pagas em ${billMonthLabel(month)}`,
      money.format(sum(paid.map(billPaidAmount))),
      paid.length
        ? withMissingValues(plural(paid.length, 'conta paga', 'contas pagas'), paid.filter(bill => billPaidAmount(bill) === null).length)
        : 'Nenhuma conta paga');
  }

  function renderBillsMonthOptions() {
    const select = billsPage.monthFilter;
    const selected = select.value;
    const months = new Set(bills.map(bill => bill.due_date.slice(0, 7)));
    months.add(localIsoDate().slice(0, 7));
    if (recurrenceAvailable && billSeries.some(series => series.active)) {
      const today = new Date();
      for (let ahead = 1; ahead <= 12; ahead += 1) months.add(localIsoDate(new Date(today.getFullYear(), today.getMonth() + ahead, 1)).slice(0, 7));
    }
    if (selected) months.add(selected);
    const options = [...months].sort().reverse().map(key => {
      const option = document.createElement('option');
      option.value = key;
      const label = billMonthLabel(key);
      option.textContent = label.charAt(0).toLocaleUpperCase('pt-BR') + label.slice(1);
      return option;
    });
    const all = document.createElement('option');
    all.value = '';
    all.textContent = 'Todos os meses';
    select.replaceChildren(all, ...options);
    select.value = selected;
  }

  function normalizeSearch(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR').trim();
  }

  function filteredBills() {
    const status = billsPage.statusFilter.value;
    const month = billsPage.monthFilter.value;
    const query = normalizeSearch(billsPage.search.value);
    const forecasts = status === 'pending' || status === 'all' ? forecastBills(month) : [];
    return bills.concat(forecasts)
      .filter(bill => {
        if (status === 'pending' && bill.paid_at) return false;
        if (status === 'late' && (bill.paid_at || daysUntil(bill.due_date) >= 0)) return false;
        if (status === 'paid' && !bill.paid_at) return false;
        if (month && bill.due_date.slice(0, 7) !== month) return false;
        return !query || normalizeSearch(bill.title).includes(query);
      })
      .sort((a, b) => {
        if (Boolean(a.paid_at) !== Boolean(b.paid_at)) return a.paid_at ? 1 : -1;
        if (a.paid_at) return (b.paid_on || '').localeCompare(a.paid_on || '') || b.due_date.localeCompare(a.due_date);
        return a.due_date.localeCompare(b.due_date);
      });
  }

  const BILL_ICONS = {
    calendar: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 9.5h17M8 3v4m8-4v4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 7h14M10 11v6m4-6v6M9 7l1-3h4l1 3M7 7l1 13h8l1-13" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  // Nome da conta e, para contas de série, "Parcela 3 de 12" ou a regra.
  function billNameBlock(bill) {
    const block = document.createElement('span');
    block.className = 'bills-row-name';
    const name = document.createElement('span');
    name.textContent = bill.title;
    block.append(name);
    const series = bill.series_id ? seriesById(bill.series_id) : null;
    if (isPayrollBill(bill)) {
      const meta = document.createElement('span');
      meta.className = 'bills-row-meta';
      meta.textContent = `Folha de pagamentos · ${payrollMonthLabel(bill.payroll_month.slice(0, 7))}`;
      block.append(meta);
    } else if (bill.forecast) {
      const meta = document.createElement('span');
      meta.className = 'bills-row-meta';
      meta.textContent = `${series && series.max_count ? `Parcela ${bill.occurrence} de ${series.max_count} · ` : ''}será criada quando a anterior for paga ou vencer`;
      block.append(meta);
    } else if (series) {
      const meta = document.createElement('span');
      meta.className = 'bills-row-meta';
      meta.textContent = series.max_count && bill.occurrence
        ? `Parcela ${bill.occurrence} de ${series.max_count}`
        : bill.paid_at || !series.active ? 'Recorrente' : `Recorrente · ${describeRule(series.rule).toLocaleLowerCase('pt-BR')}`;
      block.append(meta);
    }
    return block;
  }

  function billActionButton(label, action, bill, className) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.billAction = action;
    button.dataset.billId = bill.id;
    button.textContent = label;
    button.setAttribute('aria-label', `${label}: ${bill.title}`);
    return button;
  }

  function renderBillsTable() {
    const body = billsPage.body;
    body.replaceChildren();
    const emptyRow = text => {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.className = 'empty-row';
      cell.colSpan = 6;
      cell.textContent = text;
    };
    if (billsLoadError) {
      billsPage.listSummary.textContent = '—';
      emptyRow('Não foi possível carregar as contas.');
      return;
    }
    if (!billsLoaded) {
      billsPage.listSummary.textContent = 'Carregando…';
      emptyRow('Carregando…');
      return;
    }
    const visible = filteredBills();
    const total = visible.reduce((sum, bill) => sum + (bill.paid_at ? (billPaidAmount(bill) || 0) : Number(bill.amount || 0)), 0);
    billsPage.listSummary.textContent = visible.length
      ? `${plural(visible.length, 'conta', 'contas')} · ${money.format(total)}`
      : 'Nenhuma conta neste filtro';
    if (!visible.length) {
      emptyRow(bills.length
        ? 'Nenhuma conta encontrada com esses filtros.'
        : 'Nenhuma conta cadastrada. Use “Nova conta” para criar a primeira.');
      if (bills.length) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'button bills-clear-filters';
        clear.dataset.billsClearFilters = '';
        clear.textContent = 'Limpar filtros';
        body.querySelector('.empty-row').append(document.createElement('br'), clear);
      }
      return;
    }
    visible.forEach(bill => {
      const status = billStatus(bill);
      const row = body.insertRow();
      row.className = `bills-row tone-${status.tone}`;
      row.dataset.billRow = bill.id;
      if (bill.id === editingBillId || bill.id === payingBillId) row.classList.add('is-active');
      const statusBadge = () => {
        const badge = document.createElement('span');
        badge.className = `bills-status tone-${status.tone}`;
        badge.textContent = status.text;
        return badge;
      };
      const titleCell = row.insertCell();
      titleCell.className = 'bills-row-title';
      titleCell.append(billNameBlock(bill));
      const inlineBadge = statusBadge();
      inlineBadge.classList.add('bills-status-inline');
      inlineBadge.setAttribute('aria-hidden', 'true');
      titleCell.append(inlineBadge);
      row.insertCell().textContent = formatIsoDate(bill.due_date);
      const amountCell = row.insertCell();
      amountCell.className = 'amount';
      if (bill.amount === null || bill.amount === undefined) {
        const none = document.createElement('span');
        none.className = 'bills-no-amount';
        none.textContent = 'Sem valor';
        amountCell.append(none);
      } else {
        amountCell.textContent = money.format(Number(bill.amount));
      }
      const statusCell = row.insertCell();
      statusCell.className = 'bills-status-cell';
      statusCell.append(statusBadge());
      const paymentCell = row.insertCell();
      paymentCell.className = 'bills-payment';
      if (bill.forecast) {
        paymentCell.textContent = '—';
        paymentCell.classList.add('is-empty');
      } else if (bill.paid_at) {
        const paidAmount = billPaidAmount(bill);
        paymentCell.textContent = [bill.paid_on ? formatIsoDate(bill.paid_on) : '', paidAmount === null ? '' : money.format(paidAmount)]
          .filter(Boolean).join(' · ') || 'Paga';
      } else {
        paymentCell.textContent = '—';
        paymentCell.classList.add('is-empty');
      }
      // Os botões ficam num grupo dentro da célula: a célula continua sendo célula de tabela
      // (estica na altura da linha, centraliza e recebe o fundo do hover).
      const actionsTd = row.insertCell();
      actionsTd.className = 'bills-row-actions';
      const actionsCell = document.createElement('div');
      actionsCell.className = 'bills-actions-group';
      actionsTd.append(actionsCell);
      if (bill.forecast) {
        row.classList.add('is-forecast');
        actionsTd.classList.add('is-empty');
        return;
      }
      actionsCell.append(bill.paid_at
        ? billActionButton('Desmarcar', 'undo', bill, 'contract-edit-button')
        : billActionButton('Marcar paga', 'pay', bill, 'contract-edit-button bills-pay-button'));
      // Conta da folha não tem o que editar até ser paga (valor e vencimento vêm do fechamento).
      if (!isPayrollBill(bill) || bill.paid_at) actionsCell.append(billActionButton('Editar', 'edit', bill, 'contract-edit-button'));
      if (!bill.paid_at) {
        const agenda = calendarLink(bill, 'bills-row-icon bills-agenda-link');
        agenda.innerHTML = BILL_ICONS.calendar;
        actionsCell.append(agenda);
      }
      if (isPayrollBill(bill)) return;
      const remove = billActionButton('Excluir', 'delete', bill, 'bills-row-icon bills-row-delete');
      remove.innerHTML = BILL_ICONS.trash;
      remove.title = 'Excluir conta';
      actionsCell.append(remove);
    });
  }

  function seriesState(series) {
    if (!series.active) return { text: 'Parada', tone: 'stopped' };
    const pending = bills.some(bill => bill.series_id === series.id && !bill.paid_at);
    if (!pending && !nextUpcoming(series)) return { text: 'Encerrada', tone: 'paid' };
    return { text: 'Ativa', tone: 'active' };
  }

  function renderSeriesTable() {
    const body = billsPage.seriesBody;
    body.replaceChildren();
    const emptyRow = text => {
      const cell = body.insertRow().insertCell();
      cell.className = 'empty-row';
      cell.colSpan = 6;
      cell.textContent = text;
    };
    if (billsLoadError || !billsLoaded) {
      billsPage.seriesSummary.textContent = '—';
      emptyRow(billsLoadError ? 'Não foi possível carregar as contas.' : 'Carregando…');
      return;
    }
    const states = new Map(billSeries.map(series => [series.id, seriesState(series)]));
    const running = billSeries.filter(series => states.get(series.id).text === 'Ativa').length;
    billsPage.seriesSummary.textContent = billSeries.length
      ? `${plural(running, 'ativa', 'ativas')} · ${plural(billSeries.length - running, 'parada ou encerrada', 'paradas ou encerradas')}`
      : 'Nenhuma conta recorrente';
    if (!billSeries.length) {
      emptyRow('Nenhuma conta recorrente. Ao criar ou editar uma conta, escolha uma opção em “Repetir”.');
      return;
    }
    const order = { Ativa: 0, Parada: 1, Encerrada: 2 };
    [...billSeries]
      .sort((a, b) => order[states.get(a.id).text] - order[states.get(b.id).text] || a.title.localeCompare(b.title, 'pt-BR'))
      .forEach(series => {
        const state = states.get(series.id);
        const row = body.insertRow();
        row.className = 'bills-row';
        row.dataset.seriesRow = series.id;
        const badge = () => {
          const node = document.createElement('span');
          node.className = `bills-status tone-${state.tone}`;
          node.textContent = state.text;
          return node;
        };
        const titleCell = row.insertCell();
        titleCell.className = 'bills-row-title';
        const name = document.createElement('span');
        name.className = 'bills-row-name';
        const nameText = document.createElement('span');
        nameText.textContent = series.title;
        const amount = document.createElement('span');
        amount.className = 'bills-row-meta';
        const value = seriesAmount(series);
        amount.textContent = value === null || value === undefined ? 'Sem valor' : money.format(Number(value));
        name.append(nameText, amount);
        const inline = badge();
        inline.classList.add('bills-status-inline');
        inline.setAttribute('aria-hidden', 'true');
        titleCell.append(name, inline);
        row.insertCell().textContent = describeRule(series.rule);
        const nextPending = bills
          .filter(bill => bill.series_id === series.id && !bill.paid_at)
          .sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
        const upcoming = nextPending ? null : nextUpcoming(series);
        row.insertCell().textContent = nextPending
          ? formatIsoDate(nextPending.due_date)
          : upcoming ? `${formatIsoDate(upcoming.due)} (prevista)` : '—';
        row.insertCell().textContent = describeSeriesEnd(series);
        const stateCell = row.insertCell();
        stateCell.className = 'bills-status-cell';
        stateCell.append(badge());
        const actionsTd = row.insertCell();
        actionsTd.className = 'bills-row-actions';
        const actions = document.createElement('div');
        actions.className = 'bills-actions-group';
        actionsTd.append(actions);
        const latest = latestSeriesBill(series);
        if (latest) {
          const edit = billActionButton('Editar', 'edit', latest, 'contract-edit-button');
          edit.dataset.seriesAction = 'edit';
          edit.setAttribute('aria-label', `Editar repetição: ${series.title}`);
          actions.append(edit);
        }
        if (series.active && state.text === 'Ativa') {
          const stop = document.createElement('button');
          stop.type = 'button';
          stop.className = 'contract-end-button';
          stop.dataset.seriesAction = 'stop';
          stop.dataset.seriesId = series.id;
          stop.textContent = 'Parar';
          stop.setAttribute('aria-label', `Parar repetição: ${series.title}`);
          actions.append(stop);
        }
        if (!actions.childElementCount) actionsTd.classList.add('is-empty');
      });
  }

  function setBillsView(view) {
    billsView = view === 'series' && recurrenceAvailable ? 'series' : 'list';
    [[billsPage.listTab, billsPage.listPanel, 'list'], [billsPage.seriesTab, billsPage.seriesPanel, 'series']].forEach(([tab, panel, key]) => {
      const selected = billsView === key;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
    });
    // Filtros e totais valem só para a lista de contas.
    billsPage.page.querySelector('.bills-toolbar').hidden = billsView === 'series';
    billsPage.page.querySelector('.bills-kpis').hidden = billsView === 'series';
  }

  function renderBillsPage() {
    billsPage.newButton.disabled = Boolean(billsLoadError) || !billsLoaded;
    billsPage.error.hidden = !billsLoadError;
    billsPage.error.textContent = billsLoadError;
    billsPage.seriesTab.hidden = !recurrenceAvailable;
    setBillsView(billsView);
    renderBillsMonthOptions();
    renderBillsKpis();
    renderBillsTable();
    renderSeriesTable();
  }

  function renderBills() {
    renderBillsBadges();
    renderBellList();
    renderBillsPage();
    refreshExpensesView();
    if (currentUser && hasPermission('people')) renderPayrollPage();
  }

  async function loadBills({ ensure = true } = {}) {
    const fetchBills = columns => supabaseClient
      .from('bill_reminders')
      .select(columns)
      .order('due_date', { ascending: true })
      .limit(2000);
    try {
      let result = await fetchBills(BILL_COLUMNS);
      if (result.error && payrollCloseAvailable) {
        const fallback = await fetchBills(BILL_COLUMNS_SERIES);
        if (!fallback.error) {
          console.warn('Folha: fechamento indisponível (rode 20261214120000_payroll_close.sql).', result.error);
          payrollCloseAvailable = false;
          BILL_COLUMNS = BILL_COLUMNS_SERIES;
          result = fallback;
        }
      }
      if (result.error && recurrenceAvailable) {
        // Migração das séries ainda não rodou: segue sem recorrência.
        const fallback = await fetchBills(BILL_COLUMNS_BASE);
        if (!fallback.error) {
          console.warn('Contas a pagar: recorrência indisponível (rode 20261210130000_bill_series.sql).', result.error);
          recurrenceAvailable = false;
          payrollCloseAvailable = false;
          BILL_COLUMNS = BILL_COLUMNS_BASE;
          result = fallback;
        }
      }
      if (result.error) throw result.error;
      bills = result.data || [];
      if (recurrenceAvailable) {
        const { data, error } = await supabaseClient.from('bill_series').select(SERIES_COLUMNS).limit(500);
        if (error) {
          console.warn('Contas a pagar: não foi possível ler as séries.', error);
          recurrenceAvailable = false;
          billSeries = [];
        } else {
          billSeries = data || [];
        }
      }
      billsLoadError = '';
      billsLoaded = true;
      if (ensure && await ensureSeriesOccurrences()) return loadBills({ ensure: false });
    } catch (error) {
      // Causa comum: a migração 20261210120000_bill_payment_details.sql ainda não rodou (veja o SETUP.md).
      console.error('Contas a pagar: falha ao carregar', error);
      bills = [];
      billsLoadError = 'Não foi possível carregar as contas. Recarregue a página; se continuar, avise o administrador do painel.';
    }
    renderBills();
    // Contas pagas, criadas ou removidas mudam a projeção: recalcula o fluxo de caixa (alerta do sino e do Início).
    if (hasPermission('finance')) loadCashflow();
  }

  function setBillsActionStatus(message, success = true) {
    billsPage.actionStatus.textContent = message;
    billsPage.actionStatus.classList.toggle('is-error', !success);
  }

  function setBillsOpen(open) {
    billElements.popover.hidden = !open;
    billElements.bell.setAttribute('aria-expanded', String(open));
    billElements.bell.classList.toggle('is-open', open);
  }

  function showBills() {
    if (!hasPermission('finance')) {
      showAccessDenied('Financeiro');
      return;
    }
    closeSidebar();
    setBillsOpen(false);
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('bills');
    setError('');
    closeBillEditor();
    closePayForm();
    billFocusReturn = null;
    renderBillsPage();
    billsPage.heading.focus();
    loadBills();
  }

  // ---------- Formulário de conta (nova ou edição) ----------
  // ---------- Repetição no formulário ----------
  function shortcutRule(kind, dueIso) {
    const due = parseIsoDate(dueIso) || new Date();
    if (kind === 'week') return { unit: 'week', interval: 1, weekdays: [due.getDay()] };
    if (kind === 'month') return { unit: 'month', interval: 1, mode: 'day', day: due.getDate() };
    if (kind === 'year') return { unit: 'year', interval: 1, month: due.getMonth() + 1, mode: 'day', day: due.getDate() };
    return null;
  }

  function sameRule(a, b) {
    const norm = rule => JSON.stringify({
      unit: rule.unit, interval: Number(rule.interval) || 1,
      weekdays: rule.unit === 'week' ? [...(rule.weekdays || [])].map(Number).sort() : undefined,
      month: rule.unit === 'year' ? Number(rule.month) : undefined,
      mode: rule.unit === 'month' || rule.unit === 'year' ? rule.mode : undefined,
      day: rule.mode === 'day' ? Number(rule.day) : undefined,
      nth: rule.mode === 'weekday' ? Number(rule.nth) : undefined,
      weekday: rule.mode === 'weekday' ? Number(rule.weekday) : undefined,
      business: rule.mode === 'business' ? Number(rule.business) : undefined
    });
    return Boolean(a && b) && norm(a) === norm(b);
  }

  function fillCustomRule(rule, dueIso) {
    const due = parseIsoDate(dueIso) || new Date();
    const base = rule || shortcutRule('month', dueIso);
    billsPage.repeatInterval.value = String(base.interval || 1);
    billsPage.repeatUnit.value = base.unit;
    const weekdays = base.unit === 'week' && base.weekdays ? base.weekdays.map(Number) : [due.getDay()];
    billsPage.repeatWeekdays.forEach(box => { box.checked = weekdays.includes(Number(box.value)); });
    billsPage.repeatMonth.value = String(base.month || due.getMonth() + 1);
    const mode = base.mode || 'day';
    billsPage.repeatModes.querySelectorAll('input[name="billRepeatMode"]').forEach(radio => { radio.checked = radio.value === mode; });
    billsPage.repeatDay.value = String(base.day || due.getDate());
    billsPage.repeatNth.value = String(base.nth || Math.min(5, Math.ceil(due.getDate() / 7)));
    billsPage.repeatWeekday.value = String(base.weekday ?? due.getDay());
    billsPage.repeatBusiness.value = String(base.business || 5);
  }

  // Atalho que corresponde ao formato da regra (sem depender da data da conta aberta).
  function shortcutKind(rule) {
    if (!rule || Number(rule.interval) !== 1) return 'custom';
    if (rule.unit === 'week' && rule.weekdays && rule.weekdays.length === 1) return 'week';
    if (rule.unit === 'month' && rule.mode === 'day') return 'month';
    if (rule.unit === 'year' && rule.mode === 'day') return 'year';
    return 'custom';
  }

  // Repetição da série quando o formulário abriu: se a pessoa não trocar o atalho, a regra fica igual,
  // mesmo que mude o vencimento desta conta.
  let repeatInitial = { kind: 'none', rule: null };

  function fillRepeatForm(series, dueIso) {
    const rule = series && series.active ? series.rule : null;
    const kind = rule ? shortcutKind(rule) : 'none';
    repeatInitial = { kind, rule };
    billsPage.repeat.value = kind;
    fillCustomRule(rule, dueIso);
    const end = series && series.max_count ? 'count' : series && series.ends_on ? 'date' : 'never';
    billsPage.repeatEnd.querySelectorAll('input[name="billRepeatEnd"]').forEach(radio => { radio.checked = radio.value === end; });
    billsPage.repeatEndDate.value = series && series.ends_on ? series.ends_on : '';
    billsPage.repeatCount.value = series && series.max_count ? String(series.max_count) : '';
  }

  // Lê a repetição do formulário. Devolve { rule: null } (não repete), { rule, endsOn, maxCount } ou { error, field }.
  function readRepeatForm(dueIso) {
    const kind = billsPage.repeat.value;
    if (!recurrenceAvailable || kind === 'none') return { rule: null };
    let rule = kind !== 'custom' && kind === repeatInitial.kind && repeatInitial.rule ? repeatInitial.rule : shortcutRule(kind, dueIso);
    if (kind === 'custom') {
      const interval = Number(billsPage.repeatInterval.value);
      if (!Number.isInteger(interval) || interval < 1 || interval > 999) return { error: 'Informe de quanto em quanto tempo repete (1 a 999).', field: billsPage.repeatInterval };
      const unit = billsPage.repeatUnit.value;
      rule = { unit, interval };
      if (unit === 'week') {
        rule.weekdays = billsPage.repeatWeekdays.filter(box => box.checked).map(box => Number(box.value));
        if (!rule.weekdays.length) return { error: 'Marque pelo menos um dia da semana.', field: billsPage.repeatWeekdays[0] };
      }
      if (unit === 'month' || unit === 'year') {
        const mode = (billsPage.repeatModes.querySelector('input[name="billRepeatMode"]:checked') || {}).value;
        if (!mode) return { error: 'Escolha em que dia do mês a conta vence.', field: billsPage.repeatModes.querySelector('input') };
        rule.mode = mode;
        if (unit === 'year') rule.month = Number(billsPage.repeatMonth.value);
        if (mode === 'day') {
          rule.day = Number(billsPage.repeatDay.value);
          if (!Number.isInteger(rule.day) || rule.day < 1 || rule.day > 31) return { error: 'Informe um dia entre 1 e 31.', field: billsPage.repeatDay };
        }
        if (mode === 'weekday') {
          rule.nth = Number(billsPage.repeatNth.value);
          rule.weekday = Number(billsPage.repeatWeekday.value);
        }
        if (mode === 'business') {
          rule.business = Number(billsPage.repeatBusiness.value);
          if (!Number.isInteger(rule.business) || rule.business < 1 || rule.business > 23) return { error: 'Informe um dia útil entre 1 e 23.', field: billsPage.repeatBusiness };
        }
      }
    }
    const end = (billsPage.repeatEnd.querySelector('input[name="billRepeatEnd"]:checked') || {}).value || 'never';
    let endsOn = null;
    let maxCount = null;
    if (end === 'date') {
      endsOn = billsPage.repeatEndDate.value;
      if (!parseIsoDate(endsOn)) return { error: 'Informe a data em que a repetição termina.', field: billsPage.repeatEndDate };
      if (dueIso && endsOn < dueIso) return { error: 'A data de término precisa ser depois do vencimento.', field: billsPage.repeatEndDate };
    }
    if (end === 'count') {
      maxCount = Number(billsPage.repeatCount.value);
      if (!Number.isInteger(maxCount) || maxCount < 1 || maxCount > 1000) return { error: 'Informe quantas vezes a conta se repete (1 a 1000).', field: billsPage.repeatCount };
    }
    return { rule, endsOn, maxCount };
  }

  // Série como ela ficaria ao salvar, para a prévia e para validar a primeira data.
  function draftSeries(bill, dueIso, repeat) {
    const existing = bill && bill.series_id ? seriesById(bill.series_id) : null;
    const base = { rule: repeat.rule, ends_on: repeat.endsOn, max_count: repeat.maxCount, active: true };
    if (existing && existing.active && sameRule(existing.rule, repeat.rule)) {
      return { ...existing, ...base, rule: existing.rule };
    }
    if (existing) {
      const latest = latestSeriesBill(existing);
      const lastDue = [existing.last_due_on, latest && latest.due_date, bill.id === (latest && latest.id) ? dueIso : null].filter(Boolean).sort().pop();
      return { ...existing, ...base, starts_on: localIsoDate(addDays(parseIsoDate(lastDue), 1)), occurrence_offset: existing.last_occurrence };
    }
    if (bill) {
      // Conta avulsa virando recorrente: ela é a 1ª; a série começa no dia seguinte.
      return { ...base, starts_on: localIsoDate(addDays(parseIsoDate(dueIso), 1)), occurrence_offset: 1, last_occurrence: 1, last_due_on: dueIso };
    }
    return { ...base, starts_on: dueIso, occurrence_offset: 0, last_occurrence: 0, last_due_on: null };
  }

  function syncNthLabels() {
    const masc = masculineWeekday(Number(billsPage.repeatWeekday.value));
    document.getElementById('billRepeatNthPrefix').textContent = masc ? 'No' : 'Na';
    Array.from(billsPage.repeatNth.options).forEach(option => { option.textContent = (masc ? NTH_LABELS_MASC : NTH_LABELS)[Number(option.value)]; });
  }

  function syncUnitLabels() {
    const many = Number(billsPage.repeatInterval.value) > 1;
    const labels = { day: ['dia', 'dias'], week: ['semana', 'semanas'], month: ['mês', 'meses'], year: ['ano', 'anos'] };
    Array.from(billsPage.repeatUnit.options).forEach(option => { option.textContent = labels[option.value][many ? 1 : 0]; });
  }

  function syncRepeatForm() {
    syncUnitLabels();
    syncNthLabels();
    const kind = billsPage.repeat.value;
    const repeating = recurrenceAvailable && kind !== 'none';
    const unit = billsPage.repeatUnit.value;
    billsPage.repeatField.hidden = !recurrenceAvailable;
    billsPage.repeatCustom.hidden = !repeating || kind !== 'custom';
    billsPage.repeatWeekdaysRow.hidden = unit !== 'week';
    billsPage.repeatMonthRow.hidden = unit !== 'year';
    billsPage.repeatModes.hidden = unit !== 'month' && unit !== 'year';
    billsPage.repeatModes.nextElementSibling.hidden = billsPage.repeatModes.hidden;
    billsPage.repeatEnd.hidden = !repeating;
    billsPage.dueLabel.textContent = !repeating || editingBillId ? 'Vencimento' : kind === 'custom' ? 'A partir de' : 'Primeiro vencimento';
    const preview = billsPage.repeatPreview;
    preview.hidden = !repeating;
    if (!repeating) return;
    const dueIso = billsPage.editDueDate.value;
    const repeat = readRepeatForm(dueIso);
    if (!parseIsoDate(dueIso)) {
      preview.textContent = 'Informe o vencimento para ver as próximas datas.';
      return;
    }
    if (repeat.error) {
      // O erro aparece no próprio formulário ao salvar; aqui só não há prévia.
      preview.hidden = true;
      return;
    }
    const bill = editingBillId ? bills.find(entry => entry.id === editingBillId) : null;
    const draft = draftSeries(bill, dueIso, repeat);
    const items = [];
    let more = false;
    for (const item of seriesUpcoming(draft)) {
      if (item.occurrence <= (bill && bill.occurrence ? bill.occurrence : 0)) continue;
      if (items.length === 4) {
        more = true;
        break;
      }
      items.push(item);
    }
    const parts = [`${describeRule(repeat.rule)}.`];
    if (!items.length) {
      parts.push('Nenhum vencimento com esse término.');
    } else {
      if (!bill && items[0].due !== dueIso) parts.push(`A primeira conta será em ${formatIsoDate(items[0].due)}.`);
      parts.push(`${bill ? 'Próximas contas' : 'Vencimentos'}: ${items.map(item => formatIsoDate(item.due)).join(', ')}${more ? '…' : '.'}`);
    }
    if (repeat.maxCount) parts.push(`Termina depois de ${plural(repeat.maxCount, 'vez', 'vezes')}.`);
    else if (repeat.endsOn) parts.push(`Termina em ${formatIsoDate(repeat.endsOn)}.`);
    preview.textContent = parts.join(' ');
  }

  function closeBillEditor() {
    billsPage.editForm.hidden = true;
    billsPage.editForm.reset();
    clearInvalid(billsPage.editForm);
    billsPage.editStatus.textContent = '';
    editingBillId = null;
  }

  function closePayForm() {
    billsPage.payForm.hidden = true;
    billsPage.payForm.reset();
    clearInvalid(billsPage.payForm);
    billsPage.payStatus.textContent = '';
    billsPage.payStatus.classList.remove('is-warning');
    payingBillId = null;
    payingValueConfirmed = false;
  }

  function openBillEditor(bill) {
    closePayForm();
    closeBillEditor();
    editingBillId = bill ? bill.id : null;
    const isPaid = Boolean(bill && bill.paid_at);
    const inSeries = Boolean(bill && bill.series_id && seriesById(bill.series_id));
    billsPage.editHeading.textContent = inSeries ? 'Editar conta recorrente' : bill ? 'Editar conta' : 'Nova conta';
    document.getElementById('billSeriesEditNote').hidden = !inSeries;
    billsPage.editSubmit.textContent = bill ? 'Salvar alterações' : 'Salvar conta';
    billsPage.editTitle.value = bill ? bill.title : '';
    billsPage.editAmount.value = bill ? formatMoneyInput(bill.amount) : '';
    billsPage.editDueDate.value = bill ? bill.due_date : '';
    billsPage.editPaidFields.forEach(field => { field.hidden = !isPaid; });
    billsPage.editPaidOn.value = isPaid ? (bill.paid_on || localIsoDate(new Date(bill.paid_at))) : '';
    billsPage.editPaidAmount.value = isPaid ? formatMoneyInput(billPaidAmount(bill)) : '';
    fillRepeatForm(bill && bill.series_id ? seriesById(bill.series_id) : null, billsPage.editDueDate.value || localIsoDate());
    syncRepeatForm();
    // Conta da folha: só o pagamento pode ser corrigido aqui; valor, título e vencimento vêm do fechamento.
    const payroll = isPayrollBill(bill);
    [billsPage.editTitle, billsPage.editAmount, billsPage.editDueDate].forEach(field => { field.disabled = payroll; });
    if (payroll) billsPage.repeatField.hidden = true;
    document.getElementById('billPayrollEditNote').hidden = !payroll;
    setBillsActionStatus('');
    renderBillsTable();
    billsPage.editForm.hidden = false;
    billsPage.editForm.scrollIntoView({ block: 'nearest' });
    billsPage.editTitle.focus();
  }

  function openPayForm(bill) {
    closeBillEditor();
    closePayForm();
    payingBillId = bill.id;
    billsPage.payInfo.textContent = [bill.title, `vence ${formatIsoDate(bill.due_date)}`, bill.amount === null || bill.amount === undefined ? '' : money.format(Number(bill.amount))]
      .filter(Boolean).join(' · ');
    billsPage.payDate.value = localIsoDate();
    billsPage.payAmount.value = formatMoneyInput(bill.amount);
    payingValueConfirmed = false;
    setBillsActionStatus('');
    renderBillsTable();
    billsPage.payForm.hidden = false;
    billsPage.payForm.scrollIntoView({ block: 'nearest' });
    billsPage.payDate.focus();
  }

  // Devolve o foco ao botão da linha que abriu o formulário (ou a outro da mesma linha).
  function focusBillReturn() {
    const target = billFocusReturn;
    billFocusReturn = null;
    if (target && target.seriesId) {
      const edit = billsPage.seriesBody.querySelector(`[data-series-row="${CSS.escape(target.seriesId)}"] [data-series-action="edit"]`);
      if (edit && !billsPage.seriesPanel.hidden) return edit.focus();
    }
    const row = target && billsPage.body.querySelector(`[data-bill-row="${CSS.escape(target.id)}"]`);
    const button = row && (row.querySelector(`[data-bill-action="${target.action}"]`) || row.querySelector('[data-bill-action]'));
    if (button) {
      button.focus();
      button.scrollIntoView({ block: 'nearest' });
    } else {
      billsPage.heading.focus();
    }
  }

  function markInvalid(field, message, statusNode) {
    statusNode.textContent = message;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', statusNode.id);
    field.focus();
  }

  function clearInvalid(form) {
    form.querySelectorAll('[aria-invalid]').forEach(field => {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    });
  }

  function replaceBill(updated) {
    const index = bills.findIndex(bill => bill.id === updated.id);
    if (index >= 0) bills[index] = updated;
    else bills.push(updated);
  }

  billsPage.editForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearInvalid(billsPage.editForm);
    const fail = (message, field) => markInvalid(field, message, billsPage.editStatus);
    const title = billsPage.editTitle.value.trim();
    const dueDate = billsPage.editDueDate.value;
    const amount = parseMoneyInput(billsPage.editAmount.value);
    if (!title) return fail('Informe a descrição da conta.', billsPage.editTitle);
    if (Number.isNaN(amount)) return fail('Informe um valor válido, como 1.840,50, ou deixe em branco.', billsPage.editAmount);
    if (!parseIsoDate(dueDate)) return fail('Informe a data de vencimento.', billsPage.editDueDate);
    const payload = { title: title.slice(0, 120), amount, due_date: dueDate };
    const bill = editingBillId ? bills.find(entry => entry.id === editingBillId) : null;
    if (isPayrollBill(bill)) {
      // Só os dados do pagamento mudam; o resto é protegido também no banco.
      delete payload.title;
      delete payload.amount;
      delete payload.due_date;
    }
    if (bill && bill.paid_at) {
      const paidAmount = parseMoneyInput(billsPage.editPaidAmount.value);
      if (!parseIsoDate(billsPage.editPaidOn.value)) return fail('Informe a data do pagamento.', billsPage.editPaidOn);
      if (Number.isNaN(paidAmount)) return fail('Informe um valor pago válido ou deixe em branco.', billsPage.editPaidAmount);
      payload.paid_on = billsPage.editPaidOn.value;
      payload.paid_amount = paidAmount;
    }
    const repeat = isPayrollBill(bill) ? { rule: null } : readRepeatForm(dueDate);
    if (repeat.error) return fail(repeat.error, repeat.field);
    const draft = repeat.rule ? draftSeries(bill, dueDate, repeat) : null;
    if (draft && !bill && !nextUpcoming(draft)) return fail('Essa repetição não tem nenhum vencimento a partir dessa data. Confira a regra e o término.', billsPage.repeat);
    billsPage.editSubmit.disabled = true;
    billsPage.editStatus.textContent = '';
    try {
      let saved;
      if (!bill && draft) {
        // Nova conta recorrente: cria a série e a 1ª conta pela função do banco.
        const { data: series, error: seriesError } = await supabaseClient.from('bill_series').insert({
          title: payload.title, amount, rule: draft.rule, starts_on: draft.starts_on, ends_on: draft.ends_on,
          max_count: draft.max_count, occurrence_offset: 0, last_occurrence: 0, active: true
        }).select(SERIES_COLUMNS).single();
        if (seriesError) throw seriesError;
        billSeries.push(series);
        const first = nextUpcoming(series);
        const { data, error } = await supabaseClient.rpc('create_bill_occurrence', {
          p_series_id: series.id, p_occurrence: first.occurrence, p_due_date: first.due
        });
        if (error || !data || !data.id) throw error || new Error('Conta não criada');
        series.last_occurrence = first.occurrence;
        series.last_due_on = first.due;
        saved = data;
      } else {
        const query = bill
          ? supabaseClient.from('bill_reminders').update(payload).eq('id', bill.id)
          : supabaseClient.from('bill_reminders').insert(payload);
        const { data, error } = await query.select(BILL_COLUMNS).single();
        if (error) throw error;
        saved = data;
      }
      replaceBill(saved);
      if (bill && bill.paid_at) {
        // Data ou valor pago mudaram: refaz a checagem de duplicidade com os dados novos.
        await dropBillLink(saved.id);
        try { await autoLinkBills([saved]); } catch { /* fica como possível duplicada */ }
      }
      if (bill && !isPayrollBill(bill)) await saveBillRepeat(saved, repeat, draft);
      await ensureSeriesOccurrences();
      closeBillEditor();
      renderBills();
      setBillsActionStatus(bill ? `Conta “${saved.title}” atualizada.` : `Conta “${saved.title}” cadastrada${draft ? ' com repetição' : ''}.`);
      if (bill) focusBillReturn();
      else {
        billFocusReturn = null;
        billsPage.newButton.focus();
      }
    } catch (error) {
      console.error('Contas a pagar: falha ao salvar', error);
      billsPage.editStatus.textContent = 'Não foi possível salvar a conta. Tente novamente.';
    } finally {
      billsPage.editSubmit.disabled = false;
    }
  });

  // Repetição de uma conta que já existia: liga, muda ou para a série.
  async function saveBillRepeat(bill, repeat, draft) {
    if (!recurrenceAvailable) return;
    const series = bill.series_id ? seriesById(bill.series_id) : null;
    if (!series && !repeat.rule) return;
    if (!series) {
      const { data: created, error } = await supabaseClient.from('bill_series').insert({
        title: bill.title, amount: bill.amount, rule: draft.rule, starts_on: draft.starts_on, ends_on: draft.ends_on,
        max_count: draft.max_count, occurrence_offset: 1, last_occurrence: 1, last_due_on: bill.due_date, active: true
      }).select(SERIES_COLUMNS).single();
      if (error) throw error;
      billSeries.push(created);
      const { data: linked, error: linkError } = await supabaseClient.from('bill_reminders')
        .update({ series_id: created.id, occurrence: 1 }).eq('id', bill.id).select(BILL_COLUMNS).single();
      if (linkError) throw linkError;
      replaceBill(linked);
      return;
    }
    const patch = {};
    const isLatest = bill.occurrence === series.last_occurrence;
    if (isLatest && (series.title !== bill.title || series.amount !== bill.amount)) {
      patch.title = bill.title;
      patch.amount = bill.amount;
    }
    if (!repeat.rule) {
      if (series.active) patch.active = false;
    } else {
      if (!series.active) patch.active = true;
      if (series.ends_on !== draft.ends_on) patch.ends_on = draft.ends_on;
      if (series.max_count !== draft.max_count) patch.max_count = draft.max_count;
      if (!sameRule(series.rule, repeat.rule)) {
        // Regra nova vale da próxima conta em diante.
        patch.rule = draft.rule;
        patch.starts_on = draft.starts_on;
        patch.occurrence_offset = draft.occurrence_offset;
      }
    }
    if (!Object.keys(patch).length) return;
    const { data, error } = await supabaseClient.from('bill_series').update(patch).eq('id', series.id).select(SERIES_COLUMNS).single();
    if (error) throw error;
    Object.assign(series, data);
  }

  billsPage.payForm.addEventListener('submit', async event => {
    event.preventDefault();
    const bill = bills.find(entry => entry.id === payingBillId);
    if (!bill) return closePayForm();
    const paidOn = billsPage.payDate.value;
    const paidAmount = parseMoneyInput(billsPage.payAmount.value);
    clearInvalid(billsPage.payForm);
    if (!parseIsoDate(paidOn)) return markInvalid(billsPage.payDate, 'Informe a data do pagamento.', billsPage.payStatus);
    if (Number.isNaN(paidAmount)) return markInvalid(billsPage.payAmount, 'Informe um valor pago válido, como 1.840,50, ou deixe em branco.', billsPage.payStatus);
    // Conta sem valor e sem valor pago: pede o valor antes; confirmar de novo marca como paga mesmo assim.
    const noValue = paidAmount === null && (bill.amount === null || bill.amount === undefined);
    if (noValue && !payingValueConfirmed) {
      payingValueConfirmed = true;
      billsPage.payStatus.classList.add('is-warning');
      billsPage.payStatus.textContent = 'Esta conta não tem valor. Informe o valor pago. Se confirmar assim mesmo, ela entra como R$ 0,00 no Lucro até você informar o valor.';
      billsPage.payAmount.focus();
      return;
    }
    billsPage.paySubmit.disabled = true;
    billsPage.payStatus.classList.remove('is-warning');
    billsPage.payStatus.textContent = '';
    try {
      const { data, error } = await supabaseClient
        .from('bill_reminders')
        .update({ paid_at: new Date().toISOString(), paid_on: paidOn, paid_amount: paidAmount })
        .eq('id', bill.id)
        .select(BILL_COLUMNS)
        .single();
      if (error) throw error;
      replaceBill(data);
      closePayForm();
      const created = bills.length;
      await ensureSeriesOccurrences();
      renderBills();
      // Mesma conta já lançada em Despesas? Liga (uma candidata só) ou avisa que há dúvida.
      let linkNote = '';
      let attention = false;
      try {
        const result = await autoLinkBills([data]);
        if (result.linked.length) linkNote = ` Ligada à despesa lançada “${result.linked[0][1].description || 'lançamento'}”: conta uma vez só no Lucro.`;
        else if (result.ambiguous) { linkNote = ' Atenção: há mais de uma despesa lançada parecida em Despesas. Confira qual é a certa.'; attention = true; }
        refreshProfitView();
      } catch {
        linkNote = ' Não foi possível checar duplicidade com Despesas agora.';
      }
      setBillsActionStatus(`Conta “${data.title}” marcada como paga.${bills.length > created ? ' A próxima conta da repetição foi criada.' : ''}${linkNote}`, !attention);
      focusBillReturn();
    } catch (error) {
      billsPage.payStatus.textContent = 'Não foi possível registrar o pagamento. Tente novamente.';
    } finally {
      billsPage.paySubmit.disabled = false;
    }
  });

  billsPage.body.addEventListener('click', async event => {
    if (event.target.closest('[data-bills-clear-filters]')) {
      billsPage.statusFilter.value = 'all';
      billsPage.monthFilter.value = '';
      billsPage.search.value = '';
      renderBillsKpis();
      renderBillsTable();
      billsPage.search.focus();
      return;
    }
    const button = event.target.closest('[data-bill-action]');
    if (!button) return;
    const bill = bills.find(entry => entry.id === button.dataset.billId);
    if (!bill) return;
    const action = button.dataset.billAction;
    if (action === 'pay' || action === 'edit') {
      billFocusReturn = { id: bill.id, action };
      return action === 'pay' ? openPayForm(bill) : openBillEditor(bill);
    }
    let deleteScope = 'one';
    if (action === 'delete' && bill.series_id && seriesById(bill.series_id)) {
      deleteScope = await askDeleteScope(bill);
      if (deleteScope === 'cancel') return button.focus();
    } else if (action === 'delete' && !window.confirm(`Excluir a conta “${bill.title}”? Esta ação não pode ser desfeita.`)) return;
    if (action === 'undo' && !window.confirm(`Desmarcar o pagamento de “${bill.title}”? A data e o valor pagos serão apagados e a conta volta a ficar pendente.`)) return;
    button.disabled = true;
    try {
      if (action === 'undo') {
        const { data, error } = await supabaseClient
          .from('bill_reminders')
          .update({ paid_at: null, paid_on: null, paid_amount: null })
          .eq('id', bill.id)
          .select(BILL_COLUMNS)
          .single();
        if (error) throw error;
        replaceBill(data);
        await dropBillLink(bill.id);
        refreshProfitView();
        setBillsActionStatus(`Pagamento de “${bill.title}” desmarcado. A conta voltou a ficar pendente.`);
      } else if (action === 'delete' && deleteScope === 'following') {
        // Esta e as próximas: apaga as contas da série a partir desta e para a repetição.
        const series = seriesById(bill.series_id);
        const { error } = await supabaseClient.from('bill_reminders').delete()
          .eq('series_id', series.id).gte('occurrence', bill.occurrence);
        if (error) throw error;
        const removed = bills.filter(entry => entry.series_id === series.id && entry.occurrence >= bill.occurrence).map(entry => entry.id);
        bills = bills.filter(entry => !removed.includes(entry.id));
        if (removed.includes(editingBillId)) closeBillEditor();
        if (removed.includes(payingBillId)) closePayForm();
        const { data, error: stopError } = await supabaseClient.from('bill_series').update({ active: false }).eq('id', series.id).select(SERIES_COLUMNS).single();
        if (stopError) throw stopError;
        Object.assign(series, data);
        setBillsActionStatus(`${plural(removed.length, 'conta excluída', 'contas excluídas')} e repetição de “${series.title}” parada.`);
      } else if (action === 'delete') {
        const { error } = await supabaseClient.from('bill_reminders').delete().eq('id', bill.id);
        if (error) throw error;
        bills = bills.filter(entry => entry.id !== bill.id);
        if (editingBillId === bill.id) closeBillEditor();
        if (payingBillId === bill.id) closePayForm();
        setBillsActionStatus(`Conta “${bill.title}” excluída.${bill.series_id ? ' As próximas da repetição continuam.' : ''}`);
      }
      renderBills();
      if (action === 'undo') {
        billFocusReturn = { id: bill.id, action: 'pay' };
        focusBillReturn();
      } else {
        billsPage.heading.focus();
      }
    } catch (error) {
      button.disabled = false;
      setBillsActionStatus(action === 'delete'
        ? 'Não foi possível excluir a conta. Tente novamente.'
        : 'Não foi possível desmarcar o pagamento. Tente novamente.', false);
    }
  });

  // Pergunta "só esta" ou "esta e as próximas". Devolve 'one', 'following' ou 'cancel'.
  function askDeleteScope(bill) {
    const dialog = billsPage.deleteDialog;
    billsPage.deleteText.textContent = `“${bill.title}”, com vencimento em ${formatIsoDate(bill.due_date)}, se repete. Excluir só esta conta, ou esta e todas as próximas? Na segunda opção, nenhuma conta nova será criada. Não dá para desfazer.`;
    const form = dialog.querySelector('form');
    return new Promise(resolve => {
      // A escolha vem do botão no envio (síncrono); Esc ou fechar contam como cancelar.
      const finish = choice => {
        form.removeEventListener('submit', onSubmit);
        dialog.removeEventListener('cancel', onCancel);
        if (dialog.open) dialog.close(choice);
        resolve(choice);
      };
      const onSubmit = event => {
        event.preventDefault();
        finish((event.submitter && event.submitter.value) || 'cancel');
      };
      const onCancel = event => {
        event.preventDefault();
        finish('cancel');
      };
      form.addEventListener('submit', onSubmit);
      dialog.addEventListener('cancel', onCancel);
      dialog.showModal();
      document.getElementById('billDeleteCancel').focus();
    });
  }

  billsPage.seriesBody.addEventListener('click', async event => {
    const button = event.target.closest('[data-series-action]');
    if (!button) return;
    if (button.dataset.seriesAction === 'edit') {
      const bill = bills.find(entry => entry.id === button.dataset.billId);
      if (!bill) return;
      billFocusReturn = { seriesId: bill.series_id };
      openBillEditor(bill);
      return;
    }
    const series = seriesById(button.dataset.seriesId);
    if (!series || !window.confirm(`Parar a repetição de “${series.title}”? As contas já criadas continuam; nenhuma nova será criada.`)) return;
    button.disabled = true;
    try {
      const { data, error } = await supabaseClient.from('bill_series').update({ active: false }).eq('id', series.id).select(SERIES_COLUMNS).single();
      if (error) throw error;
      Object.assign(series, data);
      renderBills();
      billsPage.seriesStatus.classList.remove('is-error');
      billsPage.seriesStatus.textContent = `Repetição de “${series.title}” parada.`;
      billsPage.seriesTab.focus();
    } catch (error) {
      button.disabled = false;
      billsPage.seriesStatus.classList.add('is-error');
      billsPage.seriesStatus.textContent = 'Não foi possível parar a repetição. Tente novamente.';
    }
  });

  [billsPage.listTab, billsPage.seriesTab].forEach(tab => {
    tab.addEventListener('click', () => setBillsView(tab === billsPage.seriesTab ? 'series' : 'list'));
    tab.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const next = billsView === 'list' ? 'series' : 'list';
      setBillsView(next);
      (next === 'series' ? billsPage.seriesTab : billsPage.listTab).focus();
    });
  });

  billsPage.repeat.addEventListener('change', () => {
    if (billsPage.repeat.value === 'custom') {
      const bill = editingBillId ? bills.find(entry => entry.id === editingBillId) : null;
      const series = bill && bill.series_id ? seriesById(bill.series_id) : null;
      fillCustomRule(series && series.active ? series.rule : null, billsPage.editDueDate.value || localIsoDate());
    }
    syncRepeatForm();
  });
  [billsPage.repeatCustom, billsPage.repeatEnd].forEach(group => {
    group.addEventListener('change', syncRepeatForm);
    group.addEventListener('input', syncRepeatForm);
  });
  billsPage.editDueDate.addEventListener('change', syncRepeatForm);
  // Digitar num campo de uma opção marca a opção.
  [[billsPage.repeatDay, 'day'], [billsPage.repeatNth, 'weekday'], [billsPage.repeatWeekday, 'weekday'], [billsPage.repeatBusiness, 'business']].forEach(([field, mode]) => {
    const pick = () => {
      const radio = billsPage.repeatModes.querySelector(`input[name="billRepeatMode"][value="${mode}"]`);
      if (!radio.checked) {
        radio.checked = true;
        syncRepeatForm();
      }
    };
    // Mexer no campo (clicar, digitar, escolher) marca a opção; só passar por ele com Tab não.
    ['pointerdown', 'input', 'change'].forEach(type => field.addEventListener(type, pick));
  });
  [[billsPage.repeatEndDate, 'date'], [billsPage.repeatCount, 'count']].forEach(([field, value]) => {
    const pick = () => {
      const radio = billsPage.repeatEnd.querySelector(`input[name="billRepeatEnd"][value="${value}"]`);
      if (!radio.checked) {
        radio.checked = true;
        syncRepeatForm();
      }
    };
    ['pointerdown', 'input', 'change'].forEach(type => field.addEventListener(type, pick));
  });
  billsPage.repeatWeekday.addEventListener('change', syncNthLabels);

  billsPage.newButton.addEventListener('click', () => {
    billFocusReturn = null;
    openBillEditor(null);
  });
  billsPage.editCancel.addEventListener('click', () => {
    const fromRow = billFocusReturn;
    closeBillEditor();
    renderBillsTable();
    if (fromRow) focusBillReturn();
    else billsPage.newButton.focus();
  });
  billsPage.payCancel.addEventListener('click', () => {
    closePayForm();
    renderBillsTable();
    focusBillReturn();
  });
  [billsPage.editForm, billsPage.payForm].forEach(form => form.addEventListener('input', event => {
    if (event.target.getAttribute('aria-invalid') === 'true') {
      event.target.removeAttribute('aria-invalid');
      event.target.removeAttribute('aria-describedby');
    }
  }));
  [billsPage.statusFilter, billsPage.monthFilter].forEach(select => select.addEventListener('change', () => {
    renderBillsKpis();
    renderBillsTable();
  }));
  billsPage.search.addEventListener('input', renderBillsTable);
  billsPage.homeCard.addEventListener('click', showBills);

  // ---------- Sino ----------
  billElements.bell.addEventListener('click', () => setBillsOpen(billElements.popover.hidden));
  billElements.close.addEventListener('click', () => {
    setBillsOpen(false);
    billElements.bell.focus();
  });
  billElements.sidebarLink.addEventListener('click', showBills);
  billElements.viewAll.addEventListener('click', showBills);
  billElements.list.addEventListener('click', event => {
    const button = event.target.closest('[data-bill-pay]');
    const bill = button && bills.find(entry => entry.id === button.dataset.billPay);
    if (!bill) return;
    showBills();
    billFocusReturn = { id: bill.id, action: 'pay' };
    openPayForm(bill);
  });

  document.addEventListener('click', event => {
    if (billElements.popover.hidden) return;
    if (billElements.popover.contains(event.target) || billElements.bell.contains(event.target) || !event.target.isConnected) return;
    setBillsOpen(false);
  });
  [[billsPage.editForm, billsPage.editCancel], [billsPage.payForm, billsPage.payCancel]].forEach(([form, cancel]) => {
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel.click();
      }
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !billElements.popover.hidden) {
      setBillsOpen(false);
      billElements.bell.focus();
    }
  });

  function closeSidebar() {
    if (elements.sidebarShell.classList.contains('open')) setSidebarOpen(false);
    setProfileMenuOpen(false);
  }

  function updateFinanceExpanded() {
    elements.sidebarFinanceiro.setAttribute('aria-expanded', String(elements.sidebarFinanceGroup.classList.contains('expanded')));
  }

  function updatePeopleExpanded() {
    elements.sidebarGestaoPessoas.setAttribute('aria-expanded', String(elements.sidebarPeopleGroup.classList.contains('expanded')));
  }

  function updateSupplierExpanded() {
    elements.sidebarContratos.setAttribute('aria-expanded', String(elements.sidebarSupplierGroup.classList.contains('expanded')));
  }

  // Só um grupo do menu aberto por vez.
  function collapseOtherGroups(keep) {
    [elements.sidebarFinanceGroup, elements.sidebarPeopleGroup, elements.sidebarSupplierGroup]
      .filter(group => group !== keep)
      .forEach(group => group.classList.remove('expanded'));
    updateFinanceExpanded();
    updatePeopleExpanded();
    updateSupplierExpanded();
  }

  function setSidebarSelection(section) {
    currentSection = section;
    const links = [
      [elements.sidebarHome, 'main'],
      [elements.sidebarFinanceiro, 'finance'],
      [document.getElementById('sidebarLucro'), 'profit'],
      [document.getElementById('sidebarFluxo'), 'cashflow'],
      [elements.sidebarCompras, 'purchases'],
      [elements.sidebarVendas, 'sales'],
      [elements.sidebarNotasFiscais, 'invoice'],
      [document.getElementById('sidebarAvisos'), 'bills'],
      [elements.sidebarGestaoPessoas, 'people'],
      [elements.sidebarPersons, 'persons'],
      [elements.sidebarPonto, 'timesheet'],
      [elements.sidebarPayroll, 'payroll'],
      [elements.sidebarAppAccess, 'appAccess'],
      [elements.sidebarContratos, 'supplierManagement'],
      [elements.sidebarSupplierContracts, 'supplierContracts'],
      [elements.accountButton, 'account']
    ];
    // O histórico de alterações abre pelo menu do perfil: o botão do perfil fica marcado.
    const navKey = section === 'audit' || section === 'sheetQueue' ? 'account' : section;
    links.forEach(([button, key]) => {
      const active = navKey === key;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    elements.sidebarFinanceiro.classList.toggle('group-active', ['profit', 'cashflow', 'purchases', 'sales', 'invoice', 'bills'].includes(section));
    document.getElementById('billsPage').hidden = section !== 'bills';
    document.getElementById('profitPage').hidden = section !== 'profit';
    document.getElementById('cashflowPage').hidden = section !== 'cashflow';
    elements.appAccessPage.hidden = section !== 'appAccess';
    document.getElementById('auditPage').hidden = section !== 'audit';
    document.getElementById('sheetQueuePage').hidden = section !== 'sheetQueue';
    if (section !== 'sheetQueue') stopSheetQueueRefresh();
    elements.personsPage.hidden = section !== 'persons';
    salesApp.header.hidden = section !== 'sales';
    salesApp.page.hidden = section !== 'sales' || salesView === 'summary';
    elements.sidebarGestaoPessoas.classList.toggle('group-active', ['persons', 'timesheet', 'payroll', 'appAccess'].includes(section));
    elements.sidebarContratos.classList.toggle('group-active', section === 'supplierManagement' || section === 'supplierContracts');
    const openGroup = ['profit', 'cashflow', 'purchases', 'sales', 'invoice', 'bills'].includes(section) ? elements.sidebarFinanceGroup
      : ['persons', 'timesheet', 'payroll', 'appAccess'].includes(section) ? elements.sidebarPeopleGroup
        : section === 'supplierContracts' ? elements.sidebarSupplierGroup : null;
    if (openGroup) {
      openGroup.classList.add('expanded');
      collapseOtherGroups(openGroup);
    }
    updateFinanceExpanded();
    updatePeopleExpanded();
    updateSupplierExpanded();
    renderTopbarTrail(section);
  }

  function saveContractDraft() {
    const values = {};
    elements.contractForm.querySelectorAll('input:not([type="file"]), select, textarea').forEach(field => {
      values[field.id] = field.value;
    });
    contractDrafts[activeContractCategory] = { values, files: selectedContractFiles.slice() };
  }

  function setContractCategory(category) {
    if (activeContractCategory === category) return;
    const wasEditing = Boolean(contractBeingEdited);
    if (wasEditing) cancelContractEdit();
    else if (activeContractCategory) saveContractDraft();
    elements.contractFormCard.hidden = true;
    elements.contractActionStatus.textContent = '';
    activeContractCategory = category;
    const isCollaborator = category === 'collaborators';
    elements.supplierContractsTab.setAttribute('aria-selected', String(!isCollaborator));
    elements.collaboratorContractsPanel.hidden = !isCollaborator;
    elements.supplierContractsPanel.hidden = isCollaborator;
    setContractFormMode(false);
    elements.contractPartyTab.textContent = isCollaborator ? 'Cargo e setor' : 'Fornecedor';
    // A mensagem de status acompanha o painel que está em uso (ficha da pessoa ou contratos de fornecedores).
    (isCollaborator ? elements.collaboratorContractsPanel : elements.supplierContractsPanel).before(elements.contractActionStatus);
    elements.contractCompensationField.hidden = !isCollaborator;
    elements.contractCompensationType.disabled = !isCollaborator;
    elements.contractPaymentScheduleField.hidden = !isCollaborator;
    elements.contractPaymentSchedule.disabled = !isCollaborator;
    syncAdvancePercentField();
    elements.contractStatus.disabled = false;
    elements.workloadField.hidden = !isCollaborator;
    elements.contractWorkload.disabled = !isCollaborator;
    elements.paymentFrequencyField.hidden = isCollaborator;
    elements.contractPaymentFrequency.disabled = isCollaborator;
    elements.collaboratorFields.hidden = !isCollaborator;
    elements.collaboratorFields.querySelectorAll('input, select, textarea').forEach(field => {
      field.disabled = !isCollaborator;
    });
    elements.supplierFields.hidden = isCollaborator;
    elements.supplierFields.querySelectorAll('input, select, textarea').forEach(field => {
      field.disabled = isCollaborator;
    });
    const options = isCollaborator
      ? [['clt', 'CLT'], ['pj', 'Pessoa jurídica (PJ)'], ['internship', 'Estágio'], ['apprentice', 'Aprendiz'], ['temporary', 'Temporário'], ['other', 'Outro']]
      : [['service', 'Prestação de serviços'], ['supply', 'Fornecimento'], ['lease', 'Locação'], ['maintenance', 'Manutenção'], ['other', 'Outro']];
    elements.contractNature.replaceChildren(...options.map(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
    elements.contractForm.reset();
    elements.contractEndDate.setCustomValidity('');
    const draft = contractDrafts[category];
    selectedContractFiles = draft ? draft.files.slice() : [];
    if (draft) {
      Object.entries(draft.values).forEach(([id, value]) => {
        const field = document.getElementById(id);
        if (field && field.type !== 'file') field.value = value;
      });
    }
    updateContractAmountLabel();
    elements.contractFiles.value = '';
    elements.contractFormStatus.textContent = '';
    elements.contractFormStatus.classList.remove('success');
    setContractFormTab('terms');
    renderSelectedContractFiles();
  }

  function updateContractAmountLabel() {
    const isDaily = elements.contractCompensationType.value === 'daily';
    elements.contractAmountLabel.textContent = activeContractCategory === 'collaborators'
      ? (isDaily ? 'Valor fixo diário (R$)' : 'Salário mensal fixo (R$)')
      : 'Valor do contrato (R$)';
  }

  function openContractForm(category) {
    if (contractBeingEdited) cancelContractEdit();
    if (activeContractCategory !== category) setContractCategory(category);
    setContractFormMode(false);
    const slot = category === 'collaborators'
      ? elements.collaboratorContractFormSlot
      : elements.supplierContractFormSlot;
    slot.append(elements.contractFormCard);
    elements.contractFormCard.hidden = false;
    elements.contractActionStatus.textContent = '';
    setContractFormMessage('');
    if (category === 'collaborators') {
      fillPersonSelect(selectedPersonId || '');
      elements.collaboratorPerson.value = selectedPersonId || '';
    }
    elements.contractNature.focus();
    elements.contractFormCard.scrollIntoView({ block: 'start' });
  }

  function closeContractForm() {
    if (contractBeingEdited) {
      cancelContractEdit();
      return;
    }
    if (activeContractCategory) saveContractDraft();
    elements.contractFormCard.hidden = true;
  }

  function setContractFormMode(isEditing) {
    const collaborator = activeContractCategory === 'collaborators';
    const party = collaborator ? 'colaborador' : 'fornecedor';
    elements.contractFormHeading.textContent = isEditing
      ? `Editar contrato de ${party}`
      : `Cadastrar contrato de ${party}`;
    elements.contractFormDescription.textContent = isEditing
      ? `Atualize os dados do contrato, do ${party} e os documentos anexados.`
      : `Preencha os dados do contrato, do ${party} e anexe os documentos assinados.`;
    elements.saveContractButton.textContent = isEditing ? 'Salvar alterações' : 'Cadastrar contrato';
  }

  function restoreContractDraft(category) {
    elements.contractForm.reset();
    elements.contractStatus.disabled = false;
    elements.contractEndDate.setCustomValidity('');
    const draft = contractDrafts[category];
    selectedContractFiles = draft ? draft.files.slice() : [];
    if (draft) {
      Object.entries(draft.values).forEach(([id, value]) => {
        const field = document.getElementById(id);
        if (field && field.type !== 'file') field.value = value;
      });
    }
    elements.contractFiles.value = '';
    // O contrato de colaborador é sempre da pessoa cuja ficha está aberta.
    if (category === 'collaborators') {
      fillPersonSelect(selectedPersonId || '');
      elements.collaboratorPerson.value = selectedPersonId || '';
    }
    updateContractAmountLabel();
    setContractFormTab('terms');
    renderSelectedContractFiles();
  }

  function cancelContractEdit() {
    if (!contractBeingEdited) return;
    const { category, contract } = contractBeingEdited;
    selectedContractFiles.forEach(item => {
      if (!contract.files.includes(item)) URL.revokeObjectURL(item.url);
    });
    contractBeingEdited = null;
    restoreContractDraft(category);
    setContractFormMode(false);
    elements.contractFormCard.hidden = true;
    elements.contractFormStatus.textContent = '';
    elements.contractFormStatus.classList.remove('success');
  }

  function openContractEdit(category, index) {
    const contract = contractRecords[category][index];
    if (!contract) {
      elements.contractActionStatus.textContent = 'Não foi possível localizar o contrato para edição.';
      return;
    }
    if (contractBeingEdited) cancelContractEdit();
    if (!elements.contractFormCard.hidden && activeContractCategory) saveContractDraft();
    if (activeContractCategory !== category) setContractCategory(category);
    else restoreContractDraft(category);

    contractBeingEdited = { category, contract };
    const isCollaborator = category === 'collaborators';
    const paymentFrequencyValues = {
      Mensal: 'monthly',
      Anual: 'annual',
      'Pagamento único': 'once'
    };
    const natureOption = [...elements.contractNature.options].find(option =>
      option.value === contract.nature || option.textContent === contract.natureLabel
    );
    elements.contractNature.value = natureOption ? natureOption.value : elements.contractNature.options[0].value;
    elements.contractStatus.value = contract.status === 'ended' ? 'ended' : contract.status;
    elements.contractStatus.disabled = contract.status === 'ended';
    elements.contractStartDate.value = contract.startDate;
    elements.contractEndDate.value = contract.endDate || '';
    elements.contractAmount.value = contract.amount;
    elements.contractCompensationType.value = contract.compensationType || 'monthly';
    elements.contractPaymentSchedule.value = getPaymentScheduleValue(contract);
    elements.contractAdvancePercent.value = getAdvancePercent(contract) === null ? '' : String(getAdvancePercent(contract));
    syncAdvancePercentField();
    elements.contractWorkload.value = contract.workload || '';
    elements.contractPaymentFrequency.value = contract.paymentFrequency ||
      paymentFrequencyValues[contract.paymentFrequencyLabel] || 'monthly';
    elements.contractNotes.value = contract.notes || '';
    if (isCollaborator) {
      fillPersonSelect(contract.personId);
      elements.collaboratorPerson.value = contract.personId || '';
      document.getElementById('collaboratorRole').value = contract.role || '';
      document.getElementById('collaboratorDepartment').value = contract.department || '';
    } else {
      document.getElementById('supplierName').value = contract.party.name;
      document.getElementById('supplierDocument').value = contract.party.document;
      document.getElementById('supplierContact').value = contract.party.contact || '';
      document.getElementById('supplierPhone').value = contract.party.phone || '';
      document.getElementById('supplierEmail').value = contract.party.email || '';
      document.getElementById('supplierService').value = contract.party.service || '';
    }
    selectedContractFiles = contract.files.slice();
    elements.contractFiles.value = '';
    setContractFormMode(true);
    setContractFormTab('terms');
    renderSelectedContractFiles();
    const slot = category === 'collaborators'
      ? elements.collaboratorContractFormSlot
      : elements.supplierContractFormSlot;
    slot.append(elements.contractFormCard);
    elements.contractFormCard.hidden = false;
    elements.contractActionStatus.textContent = '';
    setContractFormMessage('');
    elements.contractNature.focus();
    elements.contractFormCard.scrollIntoView({ block: 'start' });
  }

  function setContractFormTab(tab) {
    document.querySelectorAll('[data-contract-tab]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.contractTab === tab));
    });
    document.querySelectorAll('[data-contract-panel]').forEach(panel => {
      panel.hidden = panel.dataset.contractPanel !== tab;
    });
  }

  function setContractFormMessage(message) {
    elements.contractFormStatus.textContent = message;
    elements.contractFormStatus.classList.remove('success');
  }

  function renderSelectedContractFiles() {
    elements.contractFileList.replaceChildren();
    if (!selectedContractFiles.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Nenhum arquivo selecionado.';
      elements.contractFileList.append(empty);
      return;
    }
    selectedContractFiles.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'contract-file-item';
      const name = document.createElement('span');
      name.textContent = item.file.name;
      const remove = document.createElement('button');
      remove.className = 'contract-file-remove';
      remove.type = 'button';
      remove.dataset.removeContractFile = String(index);
      remove.setAttribute('aria-label', `Remover ${item.file.name}`);
      remove.textContent = 'Remover';
      row.append(name, remove);
      elements.contractFileList.append(row);
    });
  }

  function getContractState(contract, today) {
    if (contract.status === 'suspended') return 'suspended';
    if (contract.status === 'ended' || (contract.endDate && contract.endDate < today)) return 'ended';
    if (contract.startDate > today) return 'scheduled';
    return 'active';
  }

  function formatContractDate(value) {
    if (!value) return 'Sem data final';
    const [year, month, day] = value.split('-');
    return `${day}/${month}/${year}`;
  }

  function todayDateValue() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function renderBirthdays() {
    const hasPeopleAccess = hasPermission('people');
    elements.birthdaySection.hidden = !hasPeopleAccess;
    if (!hasPeopleAccess) return;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const weekStart = new Date(today);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const weekDates = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(weekStart);
      date.setDate(weekStart.getDate() + index);
      return date;
    });
    const monthDay = date => `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const todayMonthDay = monthDay(today);
    const birthdays = contractRecords.collaborators
      .filter(contract => getContractState(contract, todayDateValue()) === 'active' && /^\d{4}-\d{2}-\d{2}$/.test(contract.party.birthDate || ''))
      .map(contract => ({
        contract,
        date: weekDates.find(date => monthDay(date) === contract.party.birthDate.slice(5))
      }))
      .filter(item => item.date)
      .sort((left, right) => left.date - right.date || left.contract.party.name.localeCompare(right.contract.party.name, 'pt-BR'));
    const todayBirthdays = birthdays.filter(item => monthDay(item.date) === todayMonthDay);
    const dateFormatter = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });

    elements.birthdayCelebration.hidden = todayBirthdays.length === 0;
    elements.birthdayCelebrationMessage.textContent = todayBirthdays.length
      ? `Hoje é aniversário de ${todayBirthdays.map(item => item.contract.party.name).join(', ')}! Feliz aniversário!`
      : '';
    elements.birthdayList.replaceChildren();

    if (!birthdays.length) {
      const empty = document.createElement('p');
      empty.className = 'birthday-empty';
      empty.textContent = 'Nenhum colaborador faz aniversário nesta semana.';
      elements.birthdayList.append(empty);
      return;
    }

    birthdays.forEach(({ contract, date }) => {
      const person = document.createElement('article');
      person.className = 'birthday-person';
      const isToday = monthDay(date) === todayMonthDay;
      person.classList.toggle('is-today', isToday);
      const name = document.createElement('strong');
      name.textContent = contract.party.name;
      const dateLabel = document.createElement('span');
      dateLabel.textContent = `${isToday ? 'Hoje · ' : ''}${dateFormatter.format(date)}`;
      person.append(name, dateLabel);
      elements.birthdayList.append(person);
    });
  }

  function appendContractDetail(container, label, value) {
    const detail = document.createElement('span');
    detail.textContent = `${label}: ${value}`;
    container.append(detail);
  }

  function getPaymentScheduleValue(contract) {
    return paymentScheduleOptions.some(option => option.value === contract.paymentSchedule)
      ? contract.paymentSchedule
      : 'monthly';
  }

  // O percentual do adiantamento só aparece quando a forma de pagamento é o adiantamento quinzenal.
  function syncAdvancePercentField() {
    const show = !elements.contractPaymentSchedule.disabled && elements.contractPaymentSchedule.value === 'advance-20-5';
    elements.contractAdvancePercentField.hidden = !show;
    elements.contractAdvancePercent.disabled = !show;
  }

  function getPaymentScheduleLabel(contract) {
    return paymentScheduleOptions.find(option => option.value === getPaymentScheduleValue(contract)).label;
  }

  function renderContractRecords() {
    const today = todayDateValue();
    [
      ['collaborators', elements.collaboratorContractList, elements.collaboratorContractCount],
      ['suppliers', elements.supplierContractList, elements.supplierContractCount]
    ].forEach(([category, list, count]) => {
      const filter = contractViewFilters[category];
      const contracts = contractRecords[category].filter(contract => getContractState(contract, today) === filter
        && (category !== 'collaborators' || contract.personId === selectedPersonId));
      const stateLabels = {
        active: ['ativo', 'ativos'],
        scheduled: ['programado', 'programados'],
        ended: ['encerrado', 'encerrados'],
        suspended: ['suspenso', 'suspensos']
      };
      count.textContent = `${contracts.length} ${contracts.length === 1 ? stateLabels[filter][0] : stateLabels[filter][1]}`;
      const heading = category === 'collaborators'
        ? elements.collaboratorContractsHeading
        : elements.supplierContractsHeading;
      const categoryLabel = category === 'collaborators' ? '' : 'de fornecedores';
      const headingLabels = {
        active: 'Contratos ativos',
        scheduled: 'Contratos programados',
        ended: 'Contratos encerrados',
        suspended: 'Contratos suspensos'
      };
      heading.textContent = `${headingLabels[filter]} ${categoryLabel}`.trim();
      document.querySelectorAll(`[data-contract-category="${category}"][data-contract-filter]`).forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.contractFilter === filter));
      });
      list.replaceChildren();
      if (!contracts.length) {
        const empty = document.createElement('div');
        empty.className = 'contract-empty';
        const state = {
          active: 'ativo',
          scheduled: 'programado',
          ended: 'encerrado',
          suspended: 'suspenso'
        }[filter];
        const contractType = category === 'collaborators' ? '' : ' de fornecedor';
        empty.textContent = `Nenhum contrato ${state}${contractType} cadastrado.`;
        list.append(empty);
        return;
      }
      contracts.forEach(contract => {
        const record = document.createElement('article');
        record.className = 'contract-record';
        const heading = document.createElement('div');
        heading.className = 'contract-record-heading';
        const identity = document.createElement('div');
        const name = document.createElement('h3');
        name.textContent = contract.party.name;
        const summary = document.createElement('p');
        summary.textContent = category === 'collaborators'
          ? `${contract.party.role} · ${contract.natureLabel}`
          : `${contract.party.service} · ${contract.natureLabel}`;
        identity.append(name, summary);
        if (contract.isDemo) {
          const demoTag = document.createElement('span');
          demoTag.className = 'contract-demo-tag';
          demoTag.textContent = 'Demonstração';
          identity.append(demoTag);
        }
        const badge = document.createElement('span');
        badge.className = 'contract-status';
        const state = getContractState(contract, today);
        badge.classList.toggle('scheduled', state === 'scheduled');
        badge.classList.toggle('ended', state === 'ended');
        badge.classList.toggle('suspended', state === 'suspended');
        badge.textContent = {
          active: 'Ativo',
          scheduled: 'Programado',
          ended: 'Encerrado',
          suspended: 'Suspenso'
        }[state];
        heading.append(identity, badge);
        const details = document.createElement('div');
        details.className = 'contract-record-details';
        appendContractDetail(details, 'Vigência', `${formatContractDate(contract.startDate)} a ${formatContractDate(contract.endDate)}`);
        const compensationLabel = contract.compensationType === 'daily'
          ? 'Valor fixo diário'
          : 'Salário mensal fixo';
        appendContractDetail(details, category === 'collaborators' ? compensationLabel : 'Valor contratado', money.format(contract.amount));
        appendContractDetail(details, category === 'collaborators' ? 'CPF' : 'CNPJ', contract.party.document);
        if (category === 'collaborators') {
          if (contract.party.birthDate) appendContractDetail(details, 'Data de nascimento', formatContractDate(contract.party.birthDate));
          appendContractDetail(details, 'Forma de pagamento', getPaymentScheduleLabel(contract));
        }
        if (category === 'collaborators' && contract.party.department) {
          appendContractDetail(details, 'Departamento', contract.party.department);
        }
        if (category === 'collaborators' && contract.workload) {
          appendContractDetail(details, 'Jornada semanal', contract.workload);
        }
        if (category === 'suppliers') {
          appendContractDetail(details, 'Pagamento', contract.paymentFrequencyLabel);
          if (contract.party.contact) appendContractDetail(details, 'Contato', contract.party.contact);
        }
        if (contract.party.email) appendContractDetail(details, 'E-mail', contract.party.email);
        if (contract.party.phone) appendContractDetail(details, 'Telefone', contract.party.phone);
        record.append(heading, details);
        if (contract.notes) {
          const notes = document.createElement('p');
          notes.className = 'panel-subtitle';
          notes.textContent = `Observações: ${contract.notes}`;
          record.append(notes);
        }
        if (contract.termination) {
          const termination = document.createElement('p');
          termination.className = 'panel-subtitle';
          termination.textContent = `Encerrado em ${formatContractDate(contract.termination.date)}. Justificativa: ${contract.termination.reason}`;
          record.append(termination);
        }
        const files = document.createElement('div');
        files.className = 'contract-record-files';
        if (contract.files.length) {
          contract.files.forEach(file => {
            const link = document.createElement('a');
            link.href = file.url;
            link.download = file.file.name;
            link.textContent = `Baixar: ${file.file.name}`;
            files.append(link);
          });
        } else {
          const noFiles = document.createElement('span');
          noFiles.className = 'panel-subtitle';
          noFiles.textContent = 'Nenhum documento anexado.';
          files.append(noFiles);
        }
        record.append(files);
        if (contract.termination && contract.termination.files.length) {
          const terminationFiles = document.createElement('div');
          terminationFiles.className = 'contract-record-files';
          contract.termination.files.forEach(file => {
            const link = document.createElement('a');
            link.href = file.url;
            link.download = file.file.name;
            link.textContent = `Anexo de encerramento: ${file.file.name}`;
            terminationFiles.append(link);
          });
          record.append(terminationFiles);
        }
        const actions = document.createElement('div');
        actions.className = 'contract-record-actions';
        const editButton = document.createElement('button');
        editButton.className = 'contract-edit-button';
        editButton.type = 'button';
        editButton.dataset.editContract = 'true';
        editButton.dataset.contractCategory = category;
        editButton.dataset.contractIndex = String(contractRecords[category].indexOf(contract));
        editButton.textContent = 'Editar contrato';
        actions.append(editButton);
        if (currentUser && currentUser.isAdmin) {
          const historyButton = document.createElement('button');
          historyButton.className = 'contract-edit-button';
          historyButton.type = 'button';
          historyButton.dataset.auditContract = contract.id;
          historyButton.dataset.auditCategory = category;
          historyButton.textContent = 'Histórico';
          historyButton.setAttribute('aria-label', `Histórico do contrato de ${contract.party.name}`);
          actions.append(historyButton);
        }
        if (state === 'active' || state === 'scheduled' || state === 'suspended') {
          const endButton = document.createElement('button');
          endButton.className = 'contract-end-button';
          endButton.type = 'button';
          endButton.dataset.terminateContract = 'true';
          endButton.dataset.contractCategory = category;
          endButton.dataset.contractIndex = String(contractRecords[category].indexOf(contract));
          endButton.textContent = 'Encerrar contrato';
          actions.append(endButton);
        }
        record.append(actions);
        list.append(record);
      });
    });
  }

  function getMonthlyTimesheet() {
    const contractId = elements.timesheetEmployee.value;
    const month = elements.timesheetMonth.value;
    return getMonthlyTimesheetFor(contractId, month);
  }

  function getMonthlyTimesheetFor(contractId, month) {
    if (!contractId || !month) return null;
    const key = `${contractId}|${month}`;
    if (!monthlyTimesheets.has(key)) {
      monthlyTimesheets.set(key, {
        attendance: {},
        attachment: null,
        pendingAttachmentRemovals: [],
        isSaved: true
      });
    }
    return monthlyTimesheets.get(key);
  }

  function queueTimesheetAttachmentRemoval(timesheet) {
    const path = timesheet.attachment && timesheet.attachment.path;
    if (!path) return;
    timesheet.pendingAttachmentRemovals = timesheet.pendingAttachmentRemovals || [];
    if (!timesheet.pendingAttachmentRemovals.includes(path)) {
      timesheet.pendingAttachmentRemovals.push(path);
    }
  }

  function getCollaboratorsForMonth(month) {
    const match = month.match(/^(\d{4})-(\d{2})$/);
    if (!match) return [];
    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    const firstDay = `${match[1]}-${match[2]}-01`;
    const lastDay = `${match[1]}-${match[2]}-${String(new Date(year, monthNumber, 0).getDate()).padStart(2, '0')}`;
    return contractRecords.collaborators
      .filter(contract => {
        if (contract.status !== 'active' && contract.status !== 'ended') return false;
        const contractEnd = contract.termination?.date || contract.endDate || '9999-12-31';
        return contract.startDate <= lastDay && contractEnd >= firstDay;
      })
      .sort((left, right) => left.party.name.localeCompare(right.party.name, 'pt-BR'));
  }

  function getPayrollAttendance(contract, month) {
    const [year, monthNumber] = month.split('-').map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    const contractEnd = contract.termination?.date || contract.endDate || '9999-12-31';
    const timesheet = getMonthlyTimesheetFor(contract.id, month);
    const attendance = timesheet ? timesheet.attendance : {};
    const counts = { present: 0, absent: 0, unmarked: 0 };
    for (let day = 1; day <= lastDay; day += 1) {
      const date = `${year}-${String(monthNumber).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (date < contract.startDate || date > contractEnd) continue;
      const status = attendance[date];
      if (status === 'present') counts.present += 1;
      else if (status === 'absent') counts.absent += 1;
      else if (!status) counts.unmarked += 1;
    }
    return counts;
  }


  // ---------- Fechamento da folha: gera as contas a pagar do mês ----------
  // Dias de vencimento do fechamento. Ficam aqui, num só lugar, porque podem mudar.
  const PAYROLL_ADVANCE_DAY = 20; // adiantamento: dia 20 do próprio mês
  const PAYROLL_BALANCE_DAY = 5; // pagamento mensal e saldo: dia 5 do mês seguinte

  function isPayrollBill(bill) {
    return Boolean(bill && bill.kind === 'payroll');
  }

  function payrollMonthName(month) {
    const [year, monthNumber] = month.split('-').map(Number);
    return `${monthNames[monthNumber - 1].toLocaleLowerCase('pt-BR')}/${year}`;
  }

  function payrollMonthLabel(month) {
    return profitMonthLabel(month).toLocaleLowerCase('pt-BR');
  }

  function payrollBillsForMonth(month) {
    return bills.filter(bill => isPayrollBill(bill) && bill.payroll_month && bill.payroll_month.slice(0, 7) === month);
  }

  function payrollCalculatedAmount(contract, month) {
    const attendance = getPayrollAttendance(contract, month);
    const amount = Number(contract.amount) || 0;
    return roundMoney(contract.compensationType === 'daily' ? attendance.present * amount : amount);
  }

  function payrollDueDate(month, day, nextMonth) {
    const key = nextMonth ? shiftMonthKey(month, 1) : month;
    return `${key}-${String(day).padStart(2, '0')}`;
  }

  function getAdvancePercent(contract) {
    const value = contract.advancePercent;
    return value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  }

  // Monta o que o fechamento vai gerar. overrides: { [contractId]: texto do percentual digitado no diálogo }.
  function planPayrollClose(month, overrides = {}) {
    const entries = getCollaboratorsForMonth(month).map(contract => {
      const name = contract.party.name;
      const total = payrollCalculatedAmount(contract, month);
      const entry = { contract, name, total, schedule: getPaymentScheduleValue(contract), items: [], note: '', blocked: false, skipped: false, percent: null };
      if (total <= 0) {
        entry.skipped = true;
        entry.note = 'Pulado: valor zero neste mês.';
        return entry;
      }
      const base = `Folha ${payrollMonthName(month)} · ${name}`;
      if (entry.schedule !== 'advance-20-5') {
        entry.items.push({ part: 'full', title: base, amount: total, dueDate: payrollDueDate(month, PAYROLL_BALANCE_DAY, true), label: 'Pagamento' });
        return entry;
      }
      const typed = overrides[contract.id];
      const percent = typed !== undefined && typed !== '' ? Number(String(typed).replace(',', '.')) : getAdvancePercent(contract);
      entry.percent = typed !== undefined ? typed : percent;
      if (percent === null || !Number.isFinite(percent)) {
        entry.blocked = true;
        entry.note = 'Informe o percentual do adiantamento.';
        return entry;
      }
      if (percent < 0 || percent > 100) {
        entry.blocked = true;
        entry.note = 'O percentual deve ficar entre 0 e 100.';
        return entry;
      }
      const advance = roundMoney(total * percent / 100);
      const balance = roundMoney(total - advance);
      if (advance > 0) entry.items.push({ part: 'advance', title: `${base} · Adiantamento`, amount: advance, dueDate: payrollDueDate(month, PAYROLL_ADVANCE_DAY, false), label: 'Adiantamento' });
      if (balance > 0) entry.items.push({ part: 'balance', title: `${base} · Saldo`, amount: balance, dueDate: payrollDueDate(month, PAYROLL_BALANCE_DAY, true), label: 'Saldo' });
      return entry;
    });
    return entries;
  }

  function payrollManualExpenseCount(month) {
    const keys = [month, shiftMonthKey(month, 1)];
    return datasets.expenses.filter(entry => entry.category === PAYROLL_EXPENSE_CATEGORY
      && entry.date instanceof Date && !Number.isNaN(entry.date.getTime())
      && keys.includes(profitMonthKey(entry.date))).length;
  }

  const payrollClose = {
    dialog: document.getElementById('payrollCloseDialog'),
    summary: document.getElementById('payrollCloseSummary'),
    warnings: document.getElementById('payrollCloseWarnings'),
    rows: document.getElementById('payrollCloseRows'),
    total: document.getElementById('payrollCloseTotal'),
    status: document.getElementById('payrollCloseStatus'),
    confirm: document.getElementById('payrollCloseConfirm'),
    cancel: document.getElementById('payrollCloseCancel'),
    openButton: document.getElementById('payrollCloseButton'),
    reopenButton: document.getElementById('payrollReopenButton'),
    note: document.getElementById('payrollClosedNote'),
    overrides: {},
    month: ''
  };

  function renderPayrollCloseDialog() {
    const month = payrollClose.month;
    const entries = planPayrollClose(month, payrollClose.overrides);
    payrollClose.rows.replaceChildren();
    let totalGenerated = 0;
    let blocked = 0;
    let generated = 0;
    entries.forEach(entry => {
      const row = payrollClose.rows.insertRow();
      row.dataset.payrollCloseRow = entry.contract.id;
      row.insertCell().textContent = entry.name;
      row.insertCell().textContent = entry.schedule === 'advance-20-5' ? 'Adiantamento quinzenal' : 'Pagamento mensal';
      row.insertCell().textContent = money.format(entry.total);
      const percentCell = row.insertCell();
      if (entry.schedule === 'advance-20-5') {
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'decimal';
        input.className = 'payroll-percent-input';
        input.dataset.payrollPercent = entry.contract.id;
        input.setAttribute('aria-label', `Percentual do adiantamento de ${entry.name}`);
        input.placeholder = '0 a 100';
        input.value = entry.percent === null || entry.percent === undefined ? '' : String(entry.percent).replace('.', ',');
        if (entry.blocked) {
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-describedby', 'payrollCloseStatus');
        }
        percentCell.className = 'payroll-percent-cell';
        percentCell.append(input, document.createTextNode(' %'));
      } else {
        percentCell.textContent = '—';
      }
      const resultCell = row.insertCell();
      if (entry.items.length) {
        entry.items.forEach(item => {
          const line = document.createElement('div');
          line.textContent = `${item.label}: ${money.format(item.amount)} · vence ${formatIsoDate(item.dueDate)}`;
          resultCell.append(line);
          totalGenerated += item.amount;
        });
        generated += entry.items.length;
      }
      if (entry.note) {
        const note = document.createElement('div');
        note.className = entry.blocked ? 'payroll-close-blocked' : 'payroll-close-skipped';
        note.textContent = entry.note;
        resultCell.append(note);
      }
      if (entry.blocked) blocked += 1;
    });
    const unmarked = entries.reduce((sum, entry) => sum + (getPayrollAttendance(entry.contract, month).unmarked ? 1 : 0), 0);
    const manual = payrollManualExpenseCount(month);
    payrollClose.warnings.replaceChildren();
    if (unmarked) {
      const item = document.createElement('li');
      item.textContent = `${plural(unmarked, 'colaborador tem', 'colaboradores têm')} dias sem marcação na folha de ponto. Os valores diários consideram só os dias marcados como presentes.`;
      payrollClose.warnings.append(item);
    }
    if (manual) {
      const item = document.createElement('li');
      item.textContent = `Há ${plural(manual, 'despesa', 'despesas')} de “Salários/pagamentos” lançada(s) à mão em Despesas em ${payrollMonthLabel(month)} ou no mês seguinte. Confira para não contar o mesmo custo duas vezes.`;
      payrollClose.warnings.append(item);
    }
    payrollClose.warnings.hidden = !payrollClose.warnings.children.length;
    payrollClose.summary.textContent = `${plural(generated, 'conta será gerada', 'contas serão geradas')} para ${payrollMonthLabel(month)}.`;
    payrollClose.total.textContent = `Total a pagar: ${money.format(roundMoney(totalGenerated))}`;
    payrollClose.confirm.disabled = blocked > 0 || generated === 0;
    payrollClose.status.textContent = blocked ? 'Corrija os percentuais indicados para fechar a folha.' : generated === 0 ? 'Não há valores a pagar neste mês.' : '';
    payrollClose.status.classList.toggle('is-error', blocked > 0 || generated === 0);
  }

  function openPayrollCloseDialog() {
    const month = elements.payrollMonth.value;
    if (!month || payrollBillsForMonth(month).length) return;
    payrollClose.month = month;
    payrollClose.overrides = {};
    renderPayrollCloseDialog();
    payrollClose.dialog.showModal();
    // Botão desabilitado não recebe foco: vai para o primeiro percentual a corrigir, ou para o botão de fechar.
    const firstInvalid = payrollClose.rows.querySelector('[data-payroll-percent][aria-invalid]');
    const blockedEntry = planPayrollClose(month, {}).some(entry => entry.blocked);
    (blockedEntry && firstInvalid ? firstInvalid : payrollClose.confirm.disabled ? payrollClose.cancel : payrollClose.confirm).focus();
  }

  payrollClose.rows.addEventListener('input', event => {
    const input = event.target.closest('[data-payroll-percent]');
    if (!input) return;
    payrollClose.overrides[input.dataset.payrollPercent] = input.value.trim();
    const caret = input.selectionStart;
    renderPayrollCloseDialog();
    const again = payrollClose.rows.querySelector(`[data-payroll-percent="${CSS.escape(input.dataset.payrollPercent)}"]`);
    if (again) {
      again.focus();
      again.setSelectionRange(caret, caret);
    }
  });
  payrollClose.cancel.addEventListener('click', () => payrollClose.dialog.close());
  payrollClose.openButton.addEventListener('click', openPayrollCloseDialog);

  payrollClose.confirm.addEventListener('click', async () => {
    const month = payrollClose.month;
    const entries = planPayrollClose(month, payrollClose.overrides);
    if (entries.some(entry => entry.blocked)) return renderPayrollCloseDialog();
    const items = entries.flatMap(entry => entry.items.map(item => ({
      contract_id: entry.contract.id, part: item.part, title: item.title, amount: item.amount, due_date: item.dueDate
    })));
    if (!items.length) return;
    payrollClose.confirm.disabled = true;
    payrollClose.status.textContent = 'Fechando a folha…';
    try {
      const { data, error } = await supabaseClient.rpc('close_payroll_month', { p_month: `${month}-01`, p_items: items });
      if (error) throw error;
      (data || []).forEach(replaceBill);
      payrollClose.dialog.close();
      renderBills();
      payrollClose.reopenButton.focus();
      elements.payrollScheduleMessage.textContent = `Folha de ${payrollMonthLabel(month)} fechada: ${plural(items.length, 'conta gerada', 'contas geradas')} em Contas a pagar.`;
    } catch (error) {
      console.error('Folha: falha ao fechar o mês', error);
      payrollClose.status.textContent = error && error.message && /já está fechado/.test(error.message)
        ? 'Este mês já foi fechado. Atualize a página.'
        : 'Não foi possível fechar a folha. Nada foi gerado; tente novamente.';
      payrollClose.confirm.disabled = false;
    }
  });

  payrollClose.reopenButton.addEventListener('click', async () => {
    const month = elements.payrollMonth.value;
    const monthBills = payrollBillsForMonth(month);
    if (!monthBills.length) return;
    if (monthBills.some(bill => bill.paid_at)) {
      elements.payrollScheduleMessage.textContent = 'Há contas da folha já pagas. Desfaça os pagamentos em Contas a pagar antes de reabrir o mês.';
      return;
    }
    if (!window.confirm(`Reabrir a folha de ${payrollMonthLabel(month)}? As ${monthBills.length} contas geradas serão apagadas de Contas a pagar.`)) return;
    payrollClose.reopenButton.disabled = true;
    try {
      const { error } = await supabaseClient.rpc('reopen_payroll_month', { p_month: `${month}-01` });
      if (error) throw error;
      bills = bills.filter(bill => !monthBills.includes(bill));
      renderBills();
      payrollClose.openButton.focus();
      elements.payrollScheduleMessage.textContent = `Folha de ${payrollMonthLabel(month)} reaberta. As contas geradas foram apagadas.`;
    } catch (error) {
      console.error('Folha: falha ao reabrir o mês', error);
      elements.payrollScheduleMessage.textContent = error && error.message && /já pagas/.test(error.message)
        ? 'Há contas da folha já pagas. Desfaça os pagamentos antes de reabrir o mês.'
        : 'Não foi possível reabrir a folha. Tente novamente.';
    } finally {
      payrollClose.reopenButton.disabled = false;
    }
  });

  function renderPayrollCloseState(month) {
    const monthBills = payrollBillsForMonth(month);
    const canClose = hasPermission('finance') && payrollCloseAvailable && billsLoaded && !billsLoadError;
    payrollClose.openButton.hidden = monthBills.length > 0;
    payrollClose.reopenButton.hidden = monthBills.length === 0;
    payrollClose.openButton.disabled = !canClose;
    payrollClose.reopenButton.disabled = !canClose;
    if (monthBills.length) {
      const paid = monthBills.filter(bill => bill.paid_at).length;
      const total = monthBills.reduce((sum, bill) => sum + (Number(bill.amount) || 0), 0);
      payrollClose.note.textContent = `Mês fechado: ${plural(monthBills.length, 'conta gerada', 'contas geradas')} (${money.format(roundMoney(total))}), ${plural(paid, 'paga', 'pagas')}.`;
    } else if (!hasPermission('finance')) {
      payrollClose.note.textContent = 'Fechar a folha gera contas a pagar e exige acesso ao Financeiro.';
    } else if (!payrollCloseAvailable) {
      payrollClose.note.textContent = 'Fechamento indisponível: rode a migração 20261214120000_payroll_close.sql.';
    } else {
      payrollClose.note.textContent = 'Mês aberto: o valor ainda não virou conta a pagar.';
    }
    payrollClose.note.classList.toggle('is-closed', monthBills.length > 0);
  }

  // Compara o que está fechado com o cálculo de hoje (presença ou contrato podem ter mudado depois).
  function payrollClosedDifference(contract, month, calculated) {
    const monthBills = payrollBillsForMonth(month);
    if (!monthBills.length) return null;
    const closed = monthBills.filter(bill => bill.payroll_contract_id === contract.id);
    const closedTotal = roundMoney(closed.reduce((sum, bill) => sum + (Number(bill.amount) || 0), 0));
    // Sem conta no fechamento (valor zero na época, ou contrato novo): só diverge se hoje há valor a pagar.
    const advance = closed.find(bill => bill.payroll_part === 'advance');
    return {
      closedTotal,
      missing: !closed.length,
      diverges: closedTotal !== calculated,
      advancePercent: advance && closedTotal > 0 ? roundMoney(Number(advance.amount) / closedTotal * 100) : null
    };
  }

  function renderPayrollPage() {
    if (!elements.payrollMonth.value) {
      elements.payrollMonth.value = todayDateValue().slice(0, 7);
    }
    const month = elements.payrollMonth.value;
    const contracts = getCollaboratorsForMonth(month);
    elements.payrollRows.replaceChildren();
    elements.payrollEmpty.hidden = contracts.length > 0;
    elements.payrollPanel.hidden = contracts.length === 0;
    if (!contracts.length) {
      elements.payrollMessage.textContent = '';
      elements.payrollScheduleMessage.textContent = '';
      return;
    }

    const [year, monthNumber] = month.split('-').map(Number);
    const monthDate = new Date(year, monthNumber - 1, 1);
    const monthLabel = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(monthDate);
    elements.payrollMonthLabel.textContent = `Resumo de ${monthLabel}`;
    let total = 0;
    let collaboratorsWithUnmarkedDays = 0;
    elements.payrollScheduleMessage.textContent = '';
    contracts.forEach(contract => {
      const compensationType = contract.compensationType === 'daily' ? 'daily' : 'monthly';
      const attendance = getPayrollAttendance(contract, month);
      const amount = Number(contract.amount) || 0;
      const calculatedAmount = compensationType === 'daily'
        ? attendance.present * amount
        : amount;
      total += calculatedAmount;
      if (attendance.unmarked) collaboratorsWithUnmarkedDays += 1;

      const row = document.createElement('tr');
      const nameCell = row.insertCell();
      nameCell.textContent = `${contract.party.name}${contract.isDemo ? ' (Demonstração)' : ''}`;
      const nameNote = document.createElement('span');
      nameNote.className = 'payroll-row-note';
      nameNote.textContent = compensationType === 'daily'
        ? `${attendance.present} dia(s) trabalhado(s) × ${money.format(amount)}`
        : 'Remuneração mensal fixa; sem desconto por faltas';
      nameCell.append(nameNote);

      const compensationCell = row.insertCell();
      compensationCell.textContent = compensationType === 'daily'
        ? `${money.format(amount)} / dia`
        : `${money.format(amount)} / mês`;
      const scheduleCell = row.insertCell();
      const scheduleSelect = document.createElement('select');
      scheduleSelect.className = 'payroll-schedule-select';
      scheduleSelect.dataset.paymentSchedule = 'true';
      scheduleSelect.dataset.contractId = contract.id;
      scheduleSelect.setAttribute('aria-label', `Forma de pagamento de ${contract.party.name}`);
      paymentScheduleOptions.forEach(optionData => {
        const option = document.createElement('option');
        option.value = optionData.value;
        option.textContent = optionData.label;
        scheduleSelect.append(option);
      });
      scheduleSelect.value = getPaymentScheduleValue(contract);
      scheduleCell.append(scheduleSelect);
      row.insertCell().textContent = String(attendance.present);
      row.insertCell().textContent = String(attendance.absent);
      row.insertCell().textContent = String(attendance.unmarked);
      const amountCell = row.insertCell();
      amountCell.textContent = money.format(calculatedAmount);
      const closedInfo = payrollClosedDifference(contract, month, calculatedAmount);
      const advanceNote = text => nameNote.append(document.createElement('br'), document.createTextNode(text));
      if (closedInfo && !(closedInfo.missing && calculatedAmount === 0)) {
        // O estado do fechamento fica sob o nome, sempre visível sem rolar a tabela.
        const closedNote = document.createElement('span');
        closedNote.className = `payroll-row-note payroll-closed-state${closedInfo.diverges ? ' payroll-closed-diverges' : ''}`;
        closedNote.textContent = closedInfo.missing
          ? `Sem conta no fechamento; valor atual ${money.format(calculatedAmount)}. Reabra o mês para incluir.`
          : closedInfo.diverges
            ? `Valor divergente do fechado (${money.format(closedInfo.closedTotal)}). Reabra o mês para recalcular.`
            : 'Fechado';
        nameCell.append(closedNote);
      }
      if (closedInfo && closedInfo.advancePercent !== null) {
        advanceNote(`Adiantamento de ${String(closedInfo.advancePercent).replace('.', ',')}% no dia ${PAYROLL_ADVANCE_DAY} (fechado)`);
      } else if (getPaymentScheduleValue(contract) === 'advance-20-5' && !closedInfo) {
        const percent = getAdvancePercent(contract);
        advanceNote(percent === null
          ? 'Adiantamento: percentual a definir no contrato ou no fechamento'
          : `Adiantamento de ${String(percent).replace('.', ',')}% no dia ${PAYROLL_ADVANCE_DAY}`);
      }
      // Com o mês fechado, trocar a forma de pagamento não muda as contas já geradas.
      scheduleSelect.disabled = Boolean(closedInfo);
      elements.payrollRows.append(row);
    });
    elements.payrollTotal.textContent = `Total calculado: ${money.format(total)}`;
    renderPayrollCloseState(month);
    elements.payrollMessage.textContent = collaboratorsWithUnmarkedDays
      ? `${collaboratorsWithUnmarkedDays} colaborador(es) têm dias sem marcação; valores diários consideram somente os dias já marcados como presentes.`
      : 'Todas as datas de vigência do mês estão marcadas na folha de ponto.';
  }

  function renderTimesheetPage() {
    elements.timesheetMessage.textContent = '';
    if (!elements.timesheetMonth.value) {
      elements.timesheetMonth.value = todayDateValue().slice(0, 7);
    }
    const monthCollaborators = getCollaboratorsForMonth(elements.timesheetMonth.value);
    const previousSelection = elements.timesheetEmployee.value;
    elements.timesheetEmployee.replaceChildren();
    if (!monthCollaborators.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Nenhum colaborador neste mês';
      elements.timesheetEmployee.append(option);
      elements.timesheetEmployee.disabled = true;
      elements.timesheetEmpty.hidden = false;
      elements.timesheetActions.hidden = true;
      elements.timesheetSheet.hidden = true;
      return;
    }
    const prompt = document.createElement('option');
    prompt.value = '';
    prompt.textContent = 'Selecione um colaborador';
    elements.timesheetEmployee.append(prompt);
    monthCollaborators.forEach(contract => {
      const option = document.createElement('option');
      option.value = contract.id;
      option.textContent = `${contract.party.name} — ${contract.party.role}${contract.isDemo ? ' (Demonstração)' : ''}`;
      elements.timesheetEmployee.append(option);
    });
    elements.timesheetEmployee.disabled = false;
    elements.timesheetEmpty.hidden = true;
    elements.timesheetEmployee.value = monthCollaborators.some(contract => contract.id === previousSelection)
      ? previousSelection
      : '';
    renderTimesheetSheet();
  }

  function updateTimesheetSummary(timesheet, totalDays) {
    const values = Object.values(timesheet.attendance);
    elements.timesheetPresentCount.textContent = String(values.filter(value => value === 'present').length);
    elements.timesheetAbsentCount.textContent = String(values.filter(value => value === 'absent').length);
    elements.timesheetTotalDays.textContent = String(totalDays);
  }

  function renderTimesheetAttachment(timesheet) {
    elements.timesheetAttachmentStatus.replaceChildren();
    if (!timesheet.attachment) {
      elements.timesheetAttachmentStatus.textContent = 'Nenhuma folha mensal anexada. No fechamento do mês, anexe o espelho assinado.';
      return;
    }
    const link = document.createElement('a');
    link.href = timesheet.attachment.url;
    link.download = timesheet.attachment.file.name;
    link.textContent = `Anexo do mês: ${timesheet.attachment.file.name}`;
    const remove = document.createElement('button');
    remove.className = 'contract-file-remove';
    remove.type = 'button';
    remove.dataset.removeTimesheetAttachment = 'true';
    remove.textContent = 'Remover anexo';
    remove.setAttribute('aria-label', `Remover anexo ${timesheet.attachment.file.name}`);
    elements.timesheetAttachmentStatus.append(link, document.createTextNode(' '), remove);
  }

  function renderTimesheetSaveState(timesheet) {
    elements.saveTimesheet.disabled = timesheet.isSaved;
    elements.timesheetMessage.textContent = timesheet.isSaved
      ? 'Alterações salvas no Supabase.'
      : 'Há alterações da folha de ponto que ainda não foram salvas.';
    elements.timesheetMessage.classList.toggle('success', timesheet.isSaved);
  }

  function renderTimesheetSheet() {
    const contract = contractRecords.collaborators.find(item => item.id === elements.timesheetEmployee.value);
    if (!contract) {
      elements.timesheetActions.hidden = true;
      elements.timesheetSheet.hidden = true;
      elements.saveTimesheet.disabled = true;
      elements.timesheetMessage.textContent = '';
      elements.timesheetMessage.classList.remove('success');
      return;
    }
    elements.timesheetMessage.textContent = '';
    const [year, month] = elements.timesheetMonth.value.split('-').map(Number);
    const monthDate = new Date(year, month - 1, 1);
    const monthLabel = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(monthDate);
    const formattedMonthLabel = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);
    const totalDays = new Date(year, month, 0).getDate();
    const timesheet = getMonthlyTimesheet();
    elements.timesheetEmployeeName.textContent = `${contract.party.name}${contract.isDemo ? ' (Demonstração)' : ''}`;
    elements.timesheetEmployeeRole.textContent = contract.party.role;
    elements.timesheetMonthLabel.textContent = `Espelho de ponto · ${formattedMonthLabel}`;
    elements.timesheetTotalDays.textContent = String(totalDays);
    elements.timesheetRows.replaceChildren();
    const statusOptions = [
      ['', 'Não preenchido'],
      ['present', 'Presente'],
      ['absent', 'Ausente'],
      ['leave', 'Afastamento / atestado'],
      ['day-off', 'Folga / feriado']
    ];
    for (let day = 1; day <= totalDays; day += 1) {
      const date = new Date(year, month - 1, day);
      const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(date);
      const row = document.createElement('tr');
      const dateCell = row.insertCell();
      dateCell.textContent = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
      const weekdayCell = row.insertCell();
      weekdayCell.textContent = weekday.charAt(0).toUpperCase() + weekday.slice(1);
      const statusCell = row.insertCell();
      const select = document.createElement('select');
      select.dataset.timesheetDate = dateKey;
      select.setAttribute('aria-label', `Situação de ${dateCell.textContent}`);
      statusOptions.forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        select.append(option);
      });
      select.value = timesheet.attendance[dateKey] || '';
      statusCell.append(select);
      elements.timesheetRows.append(row);
    }
    elements.timesheetActions.hidden = false;
    elements.timesheetSheet.hidden = false;
    updateTimesheetSummary(timesheet, totalDays);
    renderTimesheetAttachment(timesheet);
    renderTimesheetSaveState(timesheet);
  }

  function setTerminationTab(tab) {
    document.querySelectorAll('[data-termination-tab]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.terminationTab === tab));
    });
    document.querySelectorAll('[data-termination-panel]').forEach(panel => {
      panel.hidden = panel.dataset.terminationPanel !== tab;
    });
  }

  function setTerminationMessage(message) {
    elements.terminationFormStatus.textContent = message;
    elements.terminationFormStatus.classList.remove('success');
  }

  function renderTerminationFiles() {
    elements.terminationFileList.replaceChildren();
    if (!selectedTerminationFiles.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Nenhum arquivo selecionado.';
      elements.terminationFileList.append(empty);
      return;
    }
    selectedTerminationFiles.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'contract-file-item';
      const name = document.createElement('span');
      name.textContent = item.file.name;
      const remove = document.createElement('button');
      remove.className = 'contract-file-remove';
      remove.type = 'button';
      remove.dataset.removeTerminationFile = String(index);
      remove.setAttribute('aria-label', `Remover ${item.file.name}`);
      remove.textContent = 'Remover';
      row.append(name, remove);
      elements.terminationFileList.append(row);
    });
  }

  function openTerminationDialog(category, index) {
    const contract = contractRecords[category][index];
    if (!contract || !elements.terminateContractDialog.showModal) {
      elements.contractActionStatus.textContent = 'Não foi possível abrir o encerramento do contrato.';
      return;
    }
    contractToTerminate = { category, contract };
    selectedTerminationFiles = [];
    elements.terminationForm.reset();
    elements.terminationReason.setCustomValidity('');
    elements.terminateContractDescription.textContent = contract.party.name;
    setTerminationTab('reason');
    setTerminationMessage('');
    renderTerminationFiles();
    elements.terminateContractDialog.showModal();
    elements.terminationReason.focus();
  }

  function cleanupTerminationDialog() {
    selectedTerminationFiles.forEach(item => URL.revokeObjectURL(item.url));
    selectedTerminationFiles = [];
    contractToTerminate = null;
    elements.terminationForm.reset();
    elements.terminationReason.setCustomValidity('');
    elements.terminationFiles.value = '';
    setTerminationTab('reason');
    setTerminationMessage('');
    renderTerminationFiles();
  }

  async function handleTerminationFormSubmit(event) {
    event.preventDefault();
    const reason = elements.terminationReason.value.trim();
    elements.terminationReason.setCustomValidity(
      reason ? '' : 'Informe a justificativa para encerrar o contrato.'
    );
    if (!elements.terminationForm.checkValidity()) {
      setTerminationTab('reason');
      elements.terminationReason.reportValidity();
      return;
    }
    if (!contractToTerminate) {
      setTerminationMessage('Selecione um contrato válido para encerrar.');
      return;
    }
    const { category, contract } = contractToTerminate;
    const previousStatus = contract.status;
    const previousTermination = contract.termination;
    const submitButton = elements.terminationForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      for (const file of selectedTerminationFiles) {
        await uploadPrivateFile(category === 'collaborators' ? 'people' : 'suppliers', file);
      }
      contract.status = 'ended';
      contract.termination = {
        date: todayDateValue(),
        reason,
        files: selectedTerminationFiles.slice()
      };
      await saveDashboardArea(category === 'collaborators' ? 'people' : 'suppliers');
    } catch (error) {
      contract.status = previousStatus;
      contract.termination = previousTermination;
      setTerminationMessage(error instanceof Error ? error.message : 'Não foi possível salvar o encerramento.');
      return;
    } finally {
      submitButton.disabled = false;
    }
    contractViewFilters[category] = 'ended';
    renderContractRecords();
    elements.contractActionStatus.textContent = 'Contrato encerrado. A justificativa e os anexos estão na aba “Encerrados”.';
    selectedTerminationFiles = [];
    contractToTerminate = null;
    elements.terminateContractDialog.close();
    if (category === 'collaborators') offerAccessDeactivation(contract);
  }

  // Ao encerrar o último contrato vigente de quem tem acesso ao app, pergunta se o acesso também deve sair.
  async function offerAccessDeactivation(contract) {
    const person = peopleById.get(contract.personId);
    if (!person || !person.access || !person.access.active) return;
    if (!currentUser || !currentUser.isAdmin) {
      elements.contractActionStatus.textContent += ` ${person.name} ainda tem acesso ao app: peça a um administrador para desativar.`;
      return;
    }
    const today = todayDateValue();
    if (personContracts(person.id).some(item => getContractState(item, today) === 'active')) return;
    if (!window.confirm(`${person.name} não tem mais contrato vigente. Desativar também o acesso ao app?`)) {
      elements.contractActionStatus.textContent += ` O acesso de ${person.name} ao app continua ativo.`;
      return;
    }
    try {
      await salesAdminRequest('POST', '', { action: 'updateAccess', id: person.access.id, active: false });
      await loadPeople();
      elements.contractActionStatus.textContent += ` Acesso de ${person.name} ao app desativado.`;
    } catch (error) {
      elements.contractActionStatus.textContent += ` Não foi possível desativar o acesso ao app: ${error instanceof Error ? error.message : 'erro desconhecido'}.`;
    }
  }

  async function handleContractFormSubmit(event) {
    event.preventDefault();
    setContractFormMessage('');
    elements.contractEndDate.setCustomValidity(
      elements.contractEndDate.value && elements.contractEndDate.value < elements.contractStartDate.value
        ? 'A data final deve ser igual ou posterior à data inicial.'
        : ''
    );
    const invalidField = [...elements.contractForm.querySelectorAll('input, select, textarea')]
      .find(field => field.willValidate && !field.validity.valid);
    if (invalidField) {
      const panel = invalidField.closest('[data-contract-panel]');
      if (panel) setContractFormTab(panel.dataset.contractPanel);
      invalidField.reportValidity();
      return;
    }
    const isCollaborator = activeContractCategory === 'collaborators';
    const collaboratorData = isCollaborator
      ? {
          personId: elements.collaboratorPerson.value,
          role: document.getElementById('collaboratorRole').value.trim(),
          department: document.getElementById('collaboratorDepartment').value.trim()
        }
      : null;
    const party = isCollaborator
      ? null
      : {
          name: document.getElementById('supplierName').value.trim(),
          document: document.getElementById('supplierDocument').value.trim(),
          contact: document.getElementById('supplierContact').value.trim(),
          email: document.getElementById('supplierEmail').value.trim(),
          phone: document.getElementById('supplierPhone').value.trim(),
          service: document.getElementById('supplierService').value.trim()
        };
    const paymentFrequencyLabels = { monthly: 'Mensal', annual: 'Anual', once: 'Pagamento único' };
    const editing = Boolean(contractBeingEdited);
    const category = activeContractCategory;
    const existingContract = editing ? contractBeingEdited.contract : null;
    const previouslyStoredFiles = editing
      ? (existingContract.files || []).filter(file => file.path)
      : [];
    const contract = {
      id: existingContract ? existingContract.id : `contract-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      status: existingContract && existingContract.status === 'ended'
        ? 'ended'
        : elements.contractStatus.value,
      nature: elements.contractNature.value,
      natureLabel: elements.contractNature.selectedOptions[0].textContent,
      startDate: elements.contractStartDate.value,
      endDate: elements.contractEndDate.value,
      amount: Number(elements.contractAmount.value),
      compensationType: isCollaborator ? elements.contractCompensationType.value : '',
      paymentSchedule: isCollaborator ? elements.contractPaymentSchedule.value : '',
      advancePercent: isCollaborator && elements.contractPaymentSchedule.value === 'advance-20-5' && elements.contractAdvancePercent.value !== ''
        ? Number(elements.contractAdvancePercent.value)
        : null,
      workload: isCollaborator ? elements.contractWorkload.value.trim() : '',
      paymentFrequency: isCollaborator ? '' : elements.contractPaymentFrequency.value,
      paymentFrequencyLabel: isCollaborator ? '' : paymentFrequencyLabels[elements.contractPaymentFrequency.value],
      notes: elements.contractNotes.value.trim(),
      ...(isCollaborator ? collaboratorData : { party }),
      files: selectedContractFiles.slice()
    };
    if (isCollaborator) attachParty(contract);
    const submitButton = elements.contractForm.querySelector('button[type="submit"]');
    const previousContract = editing ? { ...existingContract } : null;
    submitButton.disabled = true;
    try {
      for (const file of selectedContractFiles) {
        await uploadPrivateFile(category === 'collaborators' ? 'people' : 'suppliers', file);
      }
      if (editing) Object.assign(existingContract, contract);
      else contractRecords[category].unshift(contract);
      await saveDashboardArea(category === 'collaborators' ? 'people' : 'suppliers');
    } catch (error) {
      if (editing) Object.assign(existingContract, previousContract);
      else {
        const addedIndex = contractRecords[category].indexOf(contract);
        if (addedIndex >= 0) contractRecords[category].splice(addedIndex, 1);
      }
      renderContractRecords();
      setContractFormMessage(error instanceof Error ? error.message : 'Não foi possível salvar o contrato.');
      return;
    } finally {
      submitButton.disabled = false;
    }
    const removedFiles = previouslyStoredFiles.filter(file =>
      !contract.files.some(currentFile => currentFile.path === file.path)
    );
    let fileCleanupError = null;
    for (const file of removedFiles) {
      try {
        await deletePrivateFile(file.path);
      } catch (error) {
        fileCleanupError = error;
        break;
      }
    }
    if (editing) {
      existingContract.files.forEach(file => {
        if (!selectedContractFiles.includes(file)) URL.revokeObjectURL(file.url);
      });
      contractBeingEdited = null;
    } else {
      contractDrafts[category] = null;
    }
    const savedContract = existingContract || contract;
    contractViewFilters[category] = getContractState(savedContract, todayDateValue());
    renderContractRecords();
    restoreContractDraft(category);
    setContractFormMode(false);
    elements.contractStatus.disabled = false;
    elements.contractFormCard.hidden = true;
    elements.contractActionStatus.textContent = fileCleanupError
      ? `Contrato salvo, mas não foi possível remover um anexo antigo: ${fileCleanupError instanceof Error ? fileCleanupError.message : 'erro desconhecido'}`
      : editing
        ? 'Contrato atualizado com sucesso.'
        : 'Contrato cadastrado com sucesso.';
  }

  elements.home.addEventListener('click', showHome);
  elements.brandHome.addEventListener('click', showHome);
  elements.sidebarHome.addEventListener('click', showHome);
  elements.accountButton.addEventListener('click', () => {
    setProfileMenuOpen(elements.profileMenu.hidden);
  });
  elements.profileMenuAccount.addEventListener('click', () => {
    setProfileMenuOpen(false);
    showAccountPage();
  });
  elements.profileMenuSettings.addEventListener('click', () => {
    setProfileMenuOpen(false);
    showAccountPage();
    setAccountView('settings');
    elements.accountSettingsTab.focus();
  });
  elements.profileMenuUsers.addEventListener('click', () => {
    setProfileMenuOpen(false);
    showAccountPage();
    setAccountView('users');
    elements.accountUsersTab.focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!elements.profileMenu.hidden) {
      setProfileMenuOpen(false);
      elements.accountButton.focus();
    } else if (elements.sidebarShell.classList.contains('open')) {
      setSidebarOpen(false);
      elements.sidebarToggle.focus();
    }
  });
  desktopQuery.addEventListener('change', () => {
    elements.sidebarShell.classList.remove('open');
    updateSidebarExpanded();
  });
  updateSidebarExpanded();
  elements.accountDetailsTab.addEventListener('click', () => setAccountView('details'));
  elements.accountUsersTab.addEventListener('click', () => setAccountView('users'));
  elements.accountSettingsTab.addEventListener('click', () => setAccountView('settings'));
  document.getElementById('cashflowOpenSettings').addEventListener('click', () => {
    showAccountPage();
    setAccountView('settings');
    elements.accountSettingsTab.focus();
  });
  elements.homeFinance.addEventListener('click', showFinanceHome);
  elements.homeInvoice.addEventListener('click', () => showPlaceholder('invoice'));
  elements.homePeople.addEventListener('click', showPeopleHome);
  elements.peopleTimesheet.addEventListener('click', () => showPlaceholder('timesheet'));
  elements.peoplePayroll.addEventListener('click', () => showPlaceholder('payroll'));
  elements.peopleAppAccess.addEventListener('click', showAppAccess);
  elements.homeSuppliers.addEventListener('click', () => showSupplierHome());
  elements.supplierContracts.addEventListener('click', () => showPlaceholder('supplierContracts'));
  elements.homeSales.addEventListener('click', () => showModule('sales'));
  elements.homePurchases.addEventListener('click', () => showModule('expenses'));
  elements.sidebarToggle.addEventListener('click', () => {
    if (desktopQuery.matches) {
      dashboardApp.classList.toggle('sidebar-hidden');
      updateSidebarExpanded();
    } else {
      setSidebarOpen(!elements.sidebarShell.classList.contains('open'));
    }
  });
  elements.sidebarRailToggle.addEventListener('click', () => {
    const expanded = !elements.sidebarShell.classList.contains('expanded');
    elements.sidebarShell.classList.toggle('expanded', expanded);
    dashboardApp.classList.toggle('sidebar-expanded', expanded);
    elements.sidebarRailToggle.setAttribute('aria-expanded', String(expanded));
    elements.sidebarRailToggle.setAttribute('aria-label', expanded ? 'Recolher menu' : 'Expandir menu');
    elements.sidebarRailToggle.setAttribute('title', expanded ? 'Recolher menu' : 'Expandir menu');
  });
  elements.sidebarFinanceiro.addEventListener('click', () => {
    const expanded = !elements.sidebarFinanceGroup.classList.contains('expanded');
    elements.sidebarFinanceGroup.classList.toggle('expanded', expanded);
    updateFinanceExpanded();
    // Fechar o grupo só recolhe o submenu; abrir leva à página do grupo.
    if (!expanded) return;
    collapseOtherGroups(elements.sidebarFinanceGroup);
    showFinanceHome(false);
  });
  elements.sidebarGestaoPessoas.addEventListener('click', () => {
    const expanded = !elements.sidebarPeopleGroup.classList.contains('expanded');
    elements.sidebarPeopleGroup.classList.toggle('expanded', expanded);
    updatePeopleExpanded();
    // Fechar o grupo só recolhe o submenu; abrir leva à página do grupo.
    if (!expanded) return;
    collapseOtherGroups(elements.sidebarPeopleGroup);
    showPeopleHome(false);
  });
  elements.sidebarContratos.addEventListener('click', () => {
    const expanded = !elements.sidebarSupplierGroup.classList.contains('expanded');
    elements.sidebarSupplierGroup.classList.toggle('expanded', expanded);
    updateSupplierExpanded();
    // Fechar o grupo só recolhe o submenu; abrir leva à página do grupo.
    if (!expanded) return;
    collapseOtherGroups(elements.sidebarSupplierGroup);
    showSupplierHome(false);
  });
  elements.sidebarCompras.addEventListener('click', () => showModule('expenses'));
  document.getElementById('sidebarLucro').addEventListener('click', showProfit);
  document.getElementById('homeProfitButton').addEventListener('click', showProfit);
  document.getElementById('sidebarFluxo').addEventListener('click', showCashflow);
  document.getElementById('homeCashflowButton').addEventListener('click', showCashflow);
  document.getElementById('homeCashflowAlert').addEventListener('click', showCashflow);
  document.getElementById('billsCashflowAlert').addEventListener('click', () => { setBillsOpen(false); showCashflow(); });
  document.getElementById('profitMonth').addEventListener('change', renderProfit);
  document.getElementById('profitGroup').addEventListener('change', event => {
    profitState.group = event.target.value;
    renderProfit();
  });
  document.getElementById('profitTarget').addEventListener('change', async event => {
    const input = event.target;
    const raw = input.value.trim().replace('%', '').replace(',', '.');
    const previous = marginTarget;
    // Uma casa decimal em %, sem ruído de ponto flutuante (99,9 → 0,999).
    const value = raw === '' ? null : Math.round(Number(raw) * 10) / 1000;
    if (value !== null && !(value >= 0.001 && value <= 0.999)) {
      profitState.targetError = 'A meta de margem precisa ser um percentual entre 0,1 e 99,9 (ex.: 15).';
      input.value = previous === null ? '' : String(roundMoney(previous * 100));
      renderProfit();
      return;
    }
    profitState.targetError = '';
    marginTarget = value;
    renderProfit();
    try {
      await saveDashboardArea('finance');
    } catch (error) {
      marginTarget = previous;
      profitState.targetError = `Não foi possível salvar a meta de margem: ${error.message}`;
      renderProfit();
    }
  });
  elements.sidebarVendas.addEventListener('click', () => showModule('sales'));
  elements.sidebarNotasFiscais.addEventListener('click', () => showPlaceholder('invoice'));
  elements.invoiceIssuedTab.addEventListener('click', () => setInvoiceTab('issued'));
  elements.invoiceLaunchedTab.addEventListener('click', () => setInvoiceTab('launched'));
  elements.invoiceControlTab.addEventListener('click', () => setInvoiceTab('control'));
  elements.sidebarPonto.addEventListener('click', () => showPlaceholder('timesheet'));
  elements.sidebarPayroll.addEventListener('click', () => showPlaceholder('payroll'));
  elements.sidebarAppAccess.addEventListener('click', showAppAccess);
  elements.sidebarPersons.addEventListener('click', () => showPersons());
  elements.peoplePersons.addEventListener('click', () => showPersons());
  elements.sidebarSupplierContracts.addEventListener('click', () => showPlaceholder('supplierContracts'));
  document.addEventListener('click', event => {
    if (!elements.profileMenu.hidden && !event.target.closest('.sidebar-profile')) {
      setProfileMenuOpen(false);
    }
    if (!elements.sidebarShell.contains(event.target) &&
        !elements.sidebarToggle.contains(event.target) &&
        elements.sidebarShell.classList.contains('open')) {
      setSidebarOpen(false);
    }
  });
  elements.supplierContractsTab.addEventListener('click', () => setContractCategory('suppliers'));
  elements.addCollaboratorContract.addEventListener('click', () => openContractForm('collaborators'));
  elements.addSupplierContract.addEventListener('click', () => openContractForm('suppliers'));
  elements.cancelContractButton.addEventListener('click', closeContractForm);
  // Vale para a página de contratos de fornecedores e para o painel de contratos dentro da ficha da pessoa.
  const handleContractListClick = event => {
    const filterButton = event.target.closest('[data-contract-filter]');
    if (filterButton) {
      contractViewFilters[filterButton.dataset.contractCategory] = filterButton.dataset.contractFilter;
      renderContractRecords();
      return;
    }
    const editButton = event.target.closest('[data-edit-contract]');
    if (editButton) {
      openContractEdit(editButton.dataset.contractCategory, Number(editButton.dataset.contractIndex));
      return;
    }
    const endButton = event.target.closest('[data-terminate-contract]');
    if (endButton) {
      openTerminationDialog(endButton.dataset.contractCategory, Number(endButton.dataset.contractIndex));
    }
  };
  elements.contractsPage.addEventListener('click', handleContractListClick);
  elements.collaboratorContractsPanel.addEventListener('click', handleContractListClick);
  document.querySelectorAll('[data-contract-tab]').forEach(button => {
    button.addEventListener('click', () => setContractFormTab(button.dataset.contractTab));
  });
  elements.contractForm.addEventListener('submit', handleContractFormSubmit);
  elements.contractPaymentSchedule.addEventListener('change', syncAdvancePercentField);
  elements.contractForm.addEventListener('reset', () => setTimeout(syncAdvancePercentField));
  document.querySelectorAll('[data-termination-tab]').forEach(button => {
    button.addEventListener('click', () => setTerminationTab(button.dataset.terminationTab));
  });
  elements.terminationForm.addEventListener('submit', handleTerminationFormSubmit);
  elements.terminationReason.addEventListener('input', () => elements.terminationReason.setCustomValidity(''));
  elements.terminateContractDialog.addEventListener('close', cleanupTerminationDialog);
  elements.cancelTerminationButton.addEventListener('click', () => elements.terminateContractDialog.close());
  elements.terminationFiles.addEventListener('change', event => {
    const files = [...event.target.files];
    const unsupported = files.find(file => !/\.(pdf|docx?|png|jpe?g)$/i.test(file.name));
    if (unsupported) {
      setTerminationMessage(`Formato não permitido: ${unsupported.name}. Anexe PDF, Word ou imagem.`);
      elements.terminationFiles.value = '';
      return;
    }
    const addedFiles = [];
    try {
      files.forEach(file => addedFiles.push({ file, url: URL.createObjectURL(file) }));
    } catch (error) {
      addedFiles.forEach(item => URL.revokeObjectURL(item.url));
      setTerminationMessage('Não foi possível anexar os arquivos selecionados. Tente novamente.');
      elements.terminationFiles.value = '';
      return;
    }
    selectedTerminationFiles.push(...addedFiles);
    elements.terminationFiles.value = '';
    renderTerminationFiles();
    setTerminationMessage('');
  });
  elements.terminationFileList.addEventListener('click', event => {
    const button = event.target.closest('[data-remove-termination-file]');
    if (!button) return;
    const index = Number(button.dataset.removeTerminationFile);
    const [removed] = selectedTerminationFiles.splice(index, 1);
    if (removed) URL.revokeObjectURL(removed.url);
    renderTerminationFiles();
  });
  elements.timesheetMonth.value = todayDateValue().slice(0, 7);
  elements.timesheetMonth.addEventListener('change', renderTimesheetPage);
  elements.payrollMonth.value = todayDateValue().slice(0, 7);
  elements.payrollMonth.addEventListener('change', renderPayrollPage);
  elements.payrollRows.addEventListener('change', async event => {
    const select = event.target.closest('[data-payment-schedule]');
    if (!select) return;
    const contract = contractRecords.collaborators.find(item => item.id === select.dataset.contractId);
    if (!contract) {
      elements.payrollScheduleMessage.textContent = 'Não foi possível atualizar a forma de pagamento deste colaborador.';
      return;
    }
    if (!paymentScheduleOptions.some(option => option.value === select.value)) {
      elements.payrollScheduleMessage.textContent = 'Selecione uma forma de pagamento válida.';
      return;
    }
    const previousSchedule = contract.paymentSchedule;
    contract.paymentSchedule = select.value;
    select.disabled = true;
    try {
      await saveDashboardArea('people');
      elements.payrollScheduleMessage.textContent = `Forma de pagamento de ${contract.party.name} atualizada: ${getPaymentScheduleLabel(contract)}.`;
      renderContractRecords();
    } catch (error) {
      contract.paymentSchedule = previousSchedule;
      renderPayrollPage();
      elements.payrollScheduleMessage.textContent = error instanceof Error
        ? error.message
        : 'Não foi possível salvar a forma de pagamento.';
    } finally {
      select.disabled = false;
    }
  });
  elements.timesheetEmployee.addEventListener('change', renderTimesheetSheet);
  elements.timesheetRows.addEventListener('change', event => {
    const select = event.target.closest('[data-timesheet-date]');
    if (!select) return;
    const timesheet = getMonthlyTimesheet();
    if (!timesheet) return;
    if (select.value) timesheet.attendance[select.dataset.timesheetDate] = select.value;
    else delete timesheet.attendance[select.dataset.timesheetDate];
    timesheet.isSaved = false;
    updateTimesheetSummary(timesheet, elements.timesheetRows.children.length);
    renderTimesheetSaveState(timesheet);
  });
  elements.saveTimesheet.addEventListener('click', async () => {
    const timesheet = getMonthlyTimesheet();
    if (!timesheet) {
      elements.timesheetMessage.textContent = 'Selecione um colaborador e um mês antes de salvar.';
      return;
    }
    elements.saveTimesheet.disabled = true;
    try {
      if (timesheet.attachment) {
        await uploadPrivateFile('people', timesheet.attachment);
      }
      await saveDashboardArea('people');
      const pendingRemovals = timesheet.pendingAttachmentRemovals || [];
      for (let index = 0; index < pendingRemovals.length; index += 1) {
        try {
          await deletePrivateFile(pendingRemovals[index]);
        } catch (error) {
          timesheet.pendingAttachmentRemovals = pendingRemovals.slice(index);
          timesheet.isSaved = false;
          renderTimesheetSaveState(timesheet);
          elements.timesheetMessage.textContent = `Folha salva, mas não foi possível remover um anexo antigo: ${error instanceof Error ? error.message : 'erro desconhecido'}`;
          return;
        }
      }
      timesheet.pendingAttachmentRemovals = [];
      timesheet.isSaved = true;
      renderTimesheetSaveState(timesheet);
    } catch (error) {
      timesheet.isSaved = false;
      renderTimesheetSaveState(timesheet);
      elements.timesheetMessage.textContent = error instanceof Error
        ? error.message
        : 'Não foi possível salvar a folha de ponto.';
    }
  });
  elements.printTimesheet.addEventListener('click', () => window.print());
  elements.openTimesheetAttachment.addEventListener('click', () => elements.timesheetAttachmentInput.click());
  elements.timesheetAttachmentInput.addEventListener('change', event => {
    const file = event.target.files[0];
    elements.timesheetAttachmentInput.value = '';
    if (!file) return;
    if (!/\.(pdf|docx?|png|jpe?g)$/i.test(file.name)) {
      elements.timesheetMessage.textContent = `Formato não permitido: ${file.name}. Anexe PDF, Word ou imagem.`;
      return;
    }
    const timesheet = getMonthlyTimesheet();
    if (!timesheet) return;
    let url;
    try {
      url = URL.createObjectURL(file);
    } catch (error) {
      elements.timesheetMessage.textContent = 'Não foi possível anexar o arquivo. Tente novamente.';
      return;
    }
    if (timesheet.attachment) {
      queueTimesheetAttachmentRemoval(timesheet);
      URL.revokeObjectURL(timesheet.attachment.url);
    }
    timesheet.attachment = { file, url };
    timesheet.isSaved = false;
    renderTimesheetSaveState(timesheet);
    renderTimesheetAttachment(timesheet);
  });
  elements.timesheetAttachmentStatus.addEventListener('click', event => {
    const button = event.target.closest('[data-remove-timesheet-attachment]');
    if (!button) return;
    const timesheet = getMonthlyTimesheet();
    if (!timesheet || !timesheet.attachment) return;
    queueTimesheetAttachmentRemoval(timesheet);
    URL.revokeObjectURL(timesheet.attachment.url);
    timesheet.attachment = null;
    timesheet.isSaved = false;
    renderTimesheetSaveState(timesheet);
    renderTimesheetAttachment(timesheet);
  });
  elements.contractFiles.addEventListener('change', event => {
    const files = [...event.target.files];
    const unsupported = files.find(file => !/\.(pdf|docx?|png|jpe?g)$/i.test(file.name));
    if (unsupported) {
      setContractFormMessage(`Formato não permitido: ${unsupported.name}. Anexe PDF, Word ou imagem.`);
      elements.contractFiles.value = '';
      return;
    }
    const addedFiles = [];
    try {
      files.forEach(file => addedFiles.push({ file, url: URL.createObjectURL(file) }));
    } catch (error) {
      addedFiles.forEach(item => URL.revokeObjectURL(item.url));
      setContractFormMessage('Não foi possível anexar os arquivos selecionados. Tente novamente.');
      elements.contractFiles.value = '';
      return;
    }
    selectedContractFiles.push(...addedFiles);
    elements.contractFiles.value = '';
    renderSelectedContractFiles();
    setContractFormMessage('');
  });
  elements.contractFileList.addEventListener('click', event => {
    const button = event.target.closest('[data-remove-contract-file]');
    if (!button) return;
    const index = Number(button.dataset.removeContractFile);
    const [removed] = selectedContractFiles.splice(index, 1);
    if (removed && !(contractBeingEdited && contractBeingEdited.contract.files.includes(removed))) {
      URL.revokeObjectURL(removed.url);
    }
    renderSelectedContractFiles();
  });
  elements.contractEndDate.addEventListener('input', () => elements.contractEndDate.setCustomValidity(''));
  elements.contractCompensationType.addEventListener('change', updateContractAmountLabel);
  setContractCategory('collaborators');
  renderContractRecords();

  elements.logout.addEventListener('click', () => {
    elements.logout.disabled = true;
    void endSession('');
  });

  const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  function parseAmount(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const text = String(value ?? '').trim().replace(/[^\d,.-]/g, '');
    if (!text) return 0;
    const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
    const amount = Number(normalized);
    return Number.isFinite(amount) ? amount : 0;
  }

  function parseDate(value) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      if (value.getFullYear() < 1900) return null;
      return new Date(value.getFullYear(), value.getMonth(), value.getDate());
    }
    if (typeof value === 'number' && window.XLSX?.SSF) {
      const parts = XLSX.SSF.parse_date_code(value);
      if (parts && parts.y >= 1900) return new Date(parts.y, parts.m - 1, parts.d);
    }
    const text = String(value ?? '').trim();
    let match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?=$|[\s,])/);
    if (match) {
      const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
      const date = new Date(year, Number(match[2]) - 1, Number(match[1]));
      return year >= 1900 && date.getFullYear() === year && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[1]) ? date : null;
    }
    match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (match) {
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      return Number(match[1]) >= 1900 && date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null;
    }
    return null;
  }

  function setError(message = '') {
    showStatus(message, false);
  }

  function setInfo(message) {
    showStatus(message, true);
  }

  function showStatus(message, info) {
    const target = activeModule === 'sales' ? salesApp.areaStatus : elements.status;
    [elements.status, salesApp.areaStatus].forEach(node => {
      node.classList.toggle('info', info);
      node.textContent = node === target ? message : '';
    });
  }

  function findHeader(headers, names) {
    return headers.findIndex(header => names.some(name => header === name || header.startsWith(`${name} `)));
  }

  function valueAt(row, index) {
    return index < 0 ? '' : String(row[index] ?? '').trim();
  }

  async function importWorkbook(file) {
    setError('');
    if (!file) return;
    try {
      const workbook = await readWorkbook(file);
      const sheetName = workbook.SheetNames.find(name => normalize(name) === 'lancamentos') || (workbook.SheetNames.length === 1 ? workbook.SheetNames[0] : null);
      if (!sheetName) throw new Error('A planilha de despesas precisa conter a aba “Lançamentos”.');
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '', raw: true });
      if (!rows[0]) throw new Error(`Não encontrei os cabeçalhos na aba “${sheetName}”.`);
      const headers = rows[0].map(normalize);
      const indexes = {
        date: findHeader(headers, ['data']),
        description: findHeader(headers, ['descricao']),
        category: findHeader(headers, ['categoria']),
        payment: findHeader(headers, ['forma de pagamento', 'pagamento']),
        amount: findHeader(headers, ['valor']),
        receipt: findHeader(headers, ['comprovante']),
        notes: findHeader(headers, ['observacoes'])
      };
      if (indexes.date < 0 || indexes.amount < 0) throw new Error('A aba “Lançamentos” precisa ter as colunas Data e Valor.');
      const parsed = [];
      const now = new Date().toISOString();
      for (const row of rows.slice(1)) {
        const amount = parseAmount(row[indexes.amount]);
        const date = parseDate(row[indexes.date]);
        if (!(amount > 0) || !date) continue;
        // A coluna "Comprovante" do modelo traz quem recebeu: vira "Favorecido". Link continua como link.
        const receiptText = valueAt(row, indexes.receipt);
        const isLink = /^https?:\/\//i.test(receiptText);
        parsed.push({
          id: newExpenseId(),
          source: 'import',
          date,
          description: valueAt(row, indexes.description),
          category: canonicalExpenseCategory(valueAt(row, indexes.category)) || 'Outros',
          payment: valueAt(row, indexes.payment),
          amount,
          payee: isLink ? '' : receiptText,
          receipt: isLink ? receiptText : '',
          receiptFile: null,
          notes: valueAt(row, indexes.notes),
          createdBy: currentUser ? currentUser.email : '',
          createdAt: now,
          updatedBy: '',
          updatedAt: ''
        });
      }
      if (!parsed.length) throw new Error('Não encontrei lançamentos com data válida e valor maior que zero na planilha.');
      // Soma à base: pula o que já existe (mesma data, descrição, valor e favorecido).
      const existing = new Set(datasets.expenses.map(expenseFingerprint));
      const added = parsed.filter(entry => {
        const key = expenseFingerprint(entry);
        if (existing.has(key)) return false;
        existing.add(key);
        return true;
      });
      if (!added.length) {
        setInfo(`Nenhuma despesa nova: as ${number.format(parsed.length)} linhas da planilha já estavam no painel.`);
        return;
      }
      const previousData = datasets.expenses;
      datasets.expenses = [...datasets.expenses, ...added].sort((a, b) => b.date - a.date);
      try {
        await saveDashboardArea('finance');
      } catch (saveError) {
        datasets.expenses = previousData;
        throw saveError;
      }
      // Compara com as contas pagas: par sem dúvida liga sozinho; o resto fica como "possível duplicada".
      let linkNote = '';
      try {
        const { linked } = await autoLinkBills(bills.filter(bill => bill.paid_at), added);
        if (linked.length) linkNote = `; ${number.format(linked.length)} ligada(s) a contas já pagas (contam uma vez só)`;
      } catch {
        linkNote = '; não foi possível ligar às contas pagas agora';
      }
      const possible = possibleDuplicates();
      const stillPossible = added.filter(entry => (possible.byExpense.get(entry.id) || []).length).length;
      if (stillPossible) linkNote += `; ${number.format(stillPossible)} parece(m) duplicada(s) de contas pagas, confira em Despesas`;
      if (activeModule === 'expenses') syncModule();
      refreshProfitView();
      setInfo(`${number.format(added.length)} despesa(s) importada(s)${parsed.length > added.length ? `; ${number.format(parsed.length - added.length)} já estavam no painel` : ''}${linkNote}.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Ocorreu um erro ao ler a planilha.');
    } finally {
      elements.input.value = '';
    }
  }

  async function readWorkbook(file) {
    if (!window.XLSX && !(await xlsxReady)) {
      throw new Error('Não foi possível carregar o leitor de planilhas. Verifique sua conexão e tente novamente.');
    }
    // CSV: lê as células como texto para não trocar dia e mês (o leitor assumiria o formato americano).
    const options = /\.csv$/i.test(file.name) ? { raw: true, codepage: 65001 } : { cellDates: true };
    return XLSX.read(await file.arrayBuffer(), options);
  }

  // ---------- Vendas: app dos funcionários + planilhas anexadas (tudo no banco) ----------
  // <sales-parser>
  // Quantidade de sacos de gelo: célula vazia é 0; texto que não é número fica desconhecido (null).
  function parseSaleQty(value) {
    if (value === undefined || value === null) return null;
    if (String(value).trim() === '') return 0;
    const qty = typeof value === 'number' ? value : Number(String(value).trim().replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(qty) && qty >= 0 ? Math.round(qty) : null;
  }

  function isPlausibleSaleDate(date) {
    return Boolean(date) && date.getFullYear() >= 2000 && date.getFullYear() <= new Date().getFullYear() + 1;
  }

  function parseSalesRows(rows) {
    const totalColumns = headers => headers.reduce((result, header, index) => {
      if (header === 'valor total' || header.endsWith(' valor total')) result.push(index);
      return result;
    }, []);
    const headerRowIndex = rows.findIndex(row => {
      const candidate = row.map(normalize);
      return findHeader(candidate, ['data']) >= 0 &&
        findHeader(candidate, ['endereco', 'address', 'comprador', 'cliente', 'nome do cliente']) >= 0 &&
        (totalColumns(candidate).length > 0 || findHeader(candidate, ['valor', 'total', 'venda']) >= 0);
    });
    if (headerRowIndex < 0) return { entries: [], skipped: 0 };

    const headers = rows[headerRowIndex].map(normalize);
    const dateIndex = findHeader(headers, ['data']);
    const addressIndex = [['endereco', 'address'], ['comprador', 'cliente', 'nome do cliente']]
      .map(names => findHeader(headers, names)).find(index => index >= 0);
    const indexes = {
      city: findHeader(headers, ['cidade', 'municipio', 'city']),
      state: findHeader(headers, ['estado', 'uf', 'state']),
      region: findHeader(headers, ['bairro', 'regiao', 'region']),
      payment: findHeader(headers, ['forma de pagamento', 'pagamento']),
      receipt: findHeader(headers, ['comprovante']),
      iceQty: findHeader(headers, ['quantidade gelo', 'gelo qtd', 'qtd gelo', 'quantidade de gelo']),
      waterQty: findHeader(headers, ['quantidade agua', 'agua qtd', 'qtd agua', 'quantidade de agua']),
      seller: findHeader(headers, ['resp. entrega', 'resp entrega', 'responsavel', 'entregador', 'vendedor']),
      notes: findHeader(headers, ['observacao', 'observacoes', 'obs'])
    };
    // Colunas de valor total e unitário do gelo e da água: as que ficam entre a quantidade de gelo e a de água,
    // e as que vêm depois da quantidade de água (a ordem das duas pode se inverter).
    const quantityStarts = [indexes.iceQty, indexes.waterQty].filter(index => index >= 0).sort((a, b) => a - b);
    const segmentColumn = (start, pattern) => {
      if (start < 0) return -1;
      const next = quantityStarts.find(index => index > start);
      return headers.findIndex((header, index) => index > start && (next === undefined || index < next) && pattern.test(header));
    };
    const detail = {
      iceTotal: segmentColumn(indexes.iceQty, /total/),
      iceUnit: segmentColumn(indexes.iceQty, /unit/),
      waterTotal: segmentColumn(indexes.waterQty, /total/),
      waterUnit: segmentColumn(indexes.waterQty, /unit/)
    };
    const totals = totalColumns(headers);
    const amountIndexes = totals.length
      ? totals
      : [findHeader(headers, ['valor da venda', 'valor vendido', 'total da venda', 'valor', 'total', 'venda'])];
    const entries = [];
    let skipped = 0;
    for (const row of rows.slice(headerRowIndex + 1)) {
      const amount = Math.round(amountIndexes.reduce((sum, index) => sum + parseAmount(row[index]), 0) * 100) / 100;
      if (!(amount > 0)) continue;
      const address = valueAt(row, addressIndex);
      const date = parseDate(row[dateIndex]);
      if (!isPlausibleSaleDate(date)) {
        // Sem data e sem endereço é a linha de totais no fim da aba.
        if (address) skipped += 1;
        continue;
      }
      // Gelo: quantidade de sacos e, se houver colunas de gelo e de água, o valor total do gelo.
      const iceQty = indexes.iceQty >= 0 ? parseSaleQty(row[indexes.iceQty]) : null;
      const iceAmount = iceQty === null ? null
        : totals.length >= 2 ? Math.round(parseAmount(row[totals[0]]) * 100) / 100 : amount;
      const regionFromFile = valueAt(row, indexes.region) || [valueAt(row, indexes.city), valueAt(row, indexes.state)].filter(Boolean).join(', ');
      const waterQty = indexes.waterQty >= 0 ? parseSaleQty(row[indexes.waterQty]) : null;
      entries.push({
        date,
        address: address || 'Endereço não informado',
        region: regionFromFile || 'Centro de São Paulo (aproximado)',
        payment: salePaymentText(valueAt(row, indexes.payment)),
        amount,
        receipt: valueAt(row, indexes.receipt),
        iceQty,
        iceAmount,
        // Detalhes que o banco guarda (quantidade, valor unitário, água, responsável, observação).
        regionFromFile,
        rawPayment: valueAt(row, indexes.payment),
        iceUnit: detail.iceUnit >= 0 ? parseAmount(row[detail.iceUnit]) : 0,
        waterQty,
        waterUnit: detail.waterUnit >= 0 ? parseAmount(row[detail.waterUnit]) : 0,
        waterAmount: detail.waterTotal >= 0 ? Math.round(parseAmount(row[detail.waterTotal]) * 100) / 100 : 0,
        seller: valueAt(row, indexes.seller),
        notes: valueAt(row, indexes.notes)
      });
    }
    return { entries, skipped };
  }

  // Abas lidas, na ordem de preferência: a tabela do app, as abas de cada mês, "Vendas" e, por fim,
  // qualquer aba com as colunas de venda. O primeiro grupo que tiver vendas vale.
  function parseSalesWorkbook(workbook) {
    const groups = [
      name => name === 'entradas',
      name => name.startsWith('saida'),
      name => name === 'vendas',
      () => true
    ];
    let skipped = 0;
    for (const matches of groups) {
      const result = { entries: [], skipped: 0, tabs: 0 };
      for (const name of workbook.SheetNames.filter(sheet => matches(normalize(sheet)))) {
        const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '', raw: true });
        const parsed = parseSalesRows(rows);
        if (parsed.entries.length) result.tabs += 1;
        result.entries = result.entries.concat(parsed.entries);
        result.skipped += parsed.skipped;
      }
      if (result.entries.length) return result;
      skipped = Math.max(skipped, result.skipped);
    }
    throw new Error(skipped
      ? 'as vendas encontradas estão sem data válida.'
      : 'não encontrei vendas. A aba precisa ter as colunas Data, Endereço e Valor total.');
  }

  // Junta as fontes. A mesma venda (data, endereço e valor) em duas planilhas conta uma vez;
  // vendas iguais dentro da mesma planilha são vendas diferentes e contam todas.
  function mergeSalesSources(sources) {
    const counts = new Map();
    const merged = [];
    let repeated = 0;
    for (const source of sources) {
      const inSource = new Map();
      for (const entry of source.entries) {
        const key = `${entry.date.getFullYear()}-${entry.date.getMonth()}-${entry.date.getDate()}|${normalize(entry.address)}|${entry.amount.toFixed(2)}`;
        const seen = (inSource.get(key) || 0) + 1;
        inSource.set(key, seen);
        if (seen <= (counts.get(key) || 0)) {
          repeated += 1;
          continue;
        }
        merged.push({
          ...entry,
          description: entry.address,
          category: entry.region,
          paymentGroup: salePaymentGroup(entry.payment),
          notes: '',
          source: source.name
        });
      }
      inSource.forEach((count, key) => counts.set(key, Math.max(count, counts.get(key) || 0)));
    }
    merged.sort((a, b) => b.date - a.date);
    return { entries: merged, repeated };
  }
  // </sales-parser>

  function rebuildSales() {
    const { entries, repeated } = mergeSalesSources([
      { name: 'App de vendas', entries: appSheet.entries },
      ...salesSources
    ]);
    datasets.sales = entries;
    salesRepeated = repeated;
    renderSalesSources();
  }

  function refreshSalesView() {
    rebuildSales();
    refreshProfitView();
    if (activeModule !== 'sales' || moduleView.hidden) return;
    const showingAllYears = elements.year.value === '' && elements.year.options.length > 1;
    const page = currentPage;
    syncModule();
    if (showingAllYears) {
      elements.year.value = '';
      currentPage = page;
      render();
    }
  }

  // Vendas vêm do banco (public.sales): as do app e as de cada arquivo importado (lote).
  // Linha do servidor: [data, endereço, valor total, pagamento, região, comprovante, origem, lote, itens].
  // Cada item: [chave do produto, quantidade, total, nome, unidade, unidade no plural, grupo].
  function entryFromServerRow([rawDate, address, amount, payment, region, receipt, , , rawItems]) {
    const date = parseDate(rawDate);
    if (!isPlausibleSaleDate(date)) return null;
    return {
      date,
      address: String(address || '').trim() || 'Endereço não informado',
      region: region || 'Centro de São Paulo (aproximado)',
      payment: salePaymentText(payment),
      amount: Math.round(Number(amount) * 100) / 100,
      receipt: receipt || '',
      // Venda importada sem detalhe de quantidade fica sem itens.
      items: (Array.isArray(rawItems) ? rawItems : []).map(([key, qty, total, name, unit, unitPlural, group]) => ({
        key: String(key || ''),
        qty: Number(qty) || 0,
        total: Math.round((Number(total) || 0) * 100) / 100,
        name: name || '',
        unit: unit || '',
        unitPlural: unitPlural || '',
        group: group || ''
      })).filter(item => item.key && item.qty > 0)
    };
  }

  function backupStatusText(backup) {
    if (!backup) return '';
    if (!backup.configured) return 'backup na planilha não conectado';
    const parts = [];
    if (backup.dead) parts.push(`${number.format(backup.dead)} ${backup.dead === 1 ? 'venda não chegou' : 'vendas não chegaram'} na planilha (veja o administrador)`);
    if (backup.pending) parts.push(`${number.format(backup.pending)} na fila do backup`);
    if (!parts.length) parts.push(backup.lastSentAt ? `backup em dia (último envio ${new Date(backup.lastSentAt).toLocaleString('pt-BR')})` : 'backup em dia');
    return parts.join(' · ');
  }

  async function loadAppSheet() {
    const request = ++appSheet.request;
    const node = salesApp.sheetStatus;
    const refreshButton = document.getElementById('salesRefreshButton');
    refreshButton.disabled = true;
    node.className = 'sales-sheet-status';
    node.textContent = 'Lendo as vendas…';
    try {
      const result = await salesAdminRequest('GET', '?view=entries');
      if (request !== appSheet.request) return;
      const appLink = document.getElementById('salesAppLink');
      appLink.replaceChildren();
      if (result.salesAppUrl) {
        const link = document.createElement('a');
        link.href = result.salesAppUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Abrir o app dos funcionários';
        appLink.append(link);
      }
      const appEntries = [];
      const bySource = new Map(result.imports.map(batch => [batch.id, {
        id: batch.id,
        name: batch.name,
        addedAt: String(batch.createdAt || '').slice(0, 10),
        entries: []
      }]));
      let skipped = 0;
      for (const row of result.rows) {
        const entry = entryFromServerRow(row);
        if (!entry) {
          skipped += 1;
          continue;
        }
        const batchId = row[7];
        if (batchId && bySource.has(batchId)) bySource.get(batchId).entries.push(entry);
        else appEntries.push(entry);
      }
      const firstLoad = !appSheet.loaded;
      appSheet.loaded = true;
      appSheet.entries = appEntries;
      appSheet.name = 'App de vendas';
      appSheet.url = '';
      salesSources = [...bySource.values()];
      node.replaceChildren();
      node.classList.add(skipped || result.backup.dead ? 'warning' : 'ok');
      const total = appEntries.length + salesSources.reduce((sum, source) => sum + source.entries.length, 0);
      node.append(`${number.format(total)} ${total === 1 ? 'venda' : 'vendas'} no banco`);
      if (skipped) node.append(` · ${number.format(skipped)} sem data válida`);
      const backupText = backupStatusText(result.backup);
      if (backupText) node.append(` · ${backupText}`);
      // Só o administrador abre a fila; os demais veem o aviso sem o link.
      if (result.backup && result.backup.dead && currentUser && currentUser.isAdmin) {
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'link-button';
        link.textContent = 'Ver fila da planilha';
        link.addEventListener('click', () => showSheetQueue('queue'));
        node.append(' · ', link);
      }
      // Na primeira leitura, o filtro vai para o ano mais recente.
      if (firstLoad && activeModule === 'sales') elements.year.replaceChildren(new Option('Ano', ''));
      refreshSalesView();
    } catch (error) {
      if (request !== appSheet.request) return;
      node.className = 'sales-sheet-status warning';
      node.textContent = error.message;
    } finally {
      if (request === appSheet.request) refreshButton.disabled = false;
    }
  }

  function renderSalesSources() {
    const list = document.getElementById('salesSourcesList');
    const addRow = (titleText, entries, details, sourceId) => {
      const item = document.createElement('div');
      item.className = 'account-user';
      const heading = document.createElement('div');
      heading.className = 'account-user-heading';
      const title = document.createElement('h3');
      title.textContent = titleText;
      const meta = document.createElement('span');
      const years = [...new Set(entries.map(entry => entry.date.getFullYear()))].sort((a, b) => a - b);
      meta.textContent = [`${number.format(entries.length)} ${entries.length === 1 ? 'venda' : 'vendas'}`, years.join(', '), details].filter(Boolean).join(' · ');
      heading.append(title, meta);
      if (sourceId) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'contract-end-button';
        remove.dataset.removeSource = sourceId;
        remove.setAttribute('aria-label', `Remover a planilha ${titleText}`);
        remove.textContent = 'Remover';
        heading.append(remove);
      }
      item.append(heading);
      list.append(item);
    };
    list.replaceChildren();
    addRow(appSheet.name, appSheet.entries, 'principal, vem do app dos funcionários', '');
    salesSources.forEach(source => addRow(source.name, source.entries,
      source.addedAt ? `anexada em ${formatIsoDate(source.addedAt)}` : '', source.id));
    document.getElementById('salesSourcesCount').textContent = `${number.format(salesSources.length)} ${salesSources.length === 1 ? 'anexada' : 'anexadas'}`;
    document.getElementById('salesRepeatedNote').textContent = salesRepeated
      ? `${number.format(salesRepeated)} ${salesRepeated === 1 ? 'venda repetida' : 'vendas repetidas'} entre planilhas (mesma data, endereço e valor) ${salesRepeated === 1 ? 'foi contada' : 'foram contadas'} uma vez só.`
      : '';
  }

  // Só uma importação por vez (cada arquivo vira um lote no banco).
  let salesSourcesBusy = false;
  const IMPORT_CHUNK_ROWS = 500;

  // Manda as linhas de um arquivo para o banco, em pedaços: cria o lote, grava cada pedaço e conclui.
  // O lote só aparece no painel quando conclui; se algo falha no meio, nada fica pela metade.
  async function importSalesRows(name, entries, onProgress) {
    const { batchId } = await salesAdminRequest('POST', '', { action: 'importSalesBegin', name, mirror: true });
    try {
      const seen = new Map();
      const rows = entries.map(entry => {
        const key = `${serializeDateOnly(entry.date)}|${normalize(entry.address).replace(/\s+/g, ' ')}|${entry.amount.toFixed(2)}|${entry.iceQty ?? ''}|${entry.waterQty ?? ''}|${normalize(entry.rawPayment).replace(/\s+/g, ' ')}`;
        const occurrence = (seen.get(key) || 0) + 1;
        seen.set(key, occurrence);
        return {
          date: serializeDateOnly(entry.date),
          address: entry.address,
          iceQty: entry.iceQty ?? 0,
          iceUnit: entry.iceUnit ?? 0,
          iceTotal: entry.iceAmount ?? 0,
          waterQty: entry.waterQty ?? 0,
          waterUnit: entry.waterUnit ?? 0,
          waterTotal: entry.waterAmount ?? 0,
          amount: entry.amount,
          seller: entry.seller || '',
          notes: entry.notes || '',
          payment: entry.rawPayment || '',
          region: entry.regionFromFile || '',
          receipt: entry.receipt || '',
          occurrence
        };
      });
      const skipped = {};
      let sent = 0;
      for (let from = 0; from < rows.length; from += IMPORT_CHUNK_ROWS) {
        const part = rows.slice(from, from + IMPORT_CHUNK_ROWS);
        const result = await salesAdminRequest('POST', '', { action: 'importSalesChunk', batchId, rows: part });
        Object.entries(result.skipped || {}).forEach(([reason, count]) => { skipped[reason] = (skipped[reason] || 0) + count; });
        sent += part.length;
        onProgress(sent, rows.length);
      }
      const finished = await salesAdminRequest('POST', '', { action: 'importSalesFinish', batchId });
      return { ...finished, skipped };
    } catch (error) {
      // Tenta limpar o lote incompleto; se não der, o servidor descarta lotes abandonados depois de um dia.
      try {
        await salesAdminRequest('POST', '', { action: 'importSalesRemove', batchId });
      } catch { /* a limpeza é opcional */ }
      throw error;
    }
  }

  async function attachSalesFiles(files) {
    if (!files.length) return;
    if (salesSourcesBusy) {
      setError('Aguarde: outra planilha ainda está sendo importada.');
      return;
    }
    salesSourcesBusy = true;
    const attachButton = document.getElementById('salesAttachButton');
    attachButton.disabled = true;
    const done = [];
    const problems = [];
    try {
      for (const file of files) {
        try {
          setInfo(`Lendo ${file.name}…`);
          if (!/\.(xlsx|xls|csv)$/i.test(file.name)) throw new Error('use um arquivo .xlsx, .xls ou .csv.');
          if (file.size > 25 * 1024 * 1024) throw new Error('o arquivo passa de 25 MB.');
          const { entries, skipped } = parseSalesWorkbook(await readWorkbook(file));
          const name = file.name.replace(/\.(xlsx|xls|csv)$/i, '');
          const result = await importSalesRows(name, entries, (sent, total) => setInfo(`Enviando ${name}: ${number.format(sent)} de ${number.format(total)} vendas…`));
          const notes = [];
          if (skipped) notes.push(`${number.format(skipped)} ${skipped === 1 ? 'linha sem data válida ficou' : 'linhas sem data válida ficaram'} de fora`);
          const rejected = Object.entries(result.skipped).map(([reason, count]) => `${number.format(count)} ${reason}`);
          if (rejected.length) notes.push(`não importadas: ${rejected.join(', ')}`);
          if (result.alreadyThere) notes.push(`${number.format(result.alreadyThere)} já estavam em outra planilha`);
          if (result.replacedBatches) notes.push('substituiu o arquivo de mesmo nome');
          done.push(`${name}: ${number.format(result.rows)} vendas${notes.length ? ` (${notes.join('; ')})` : ''}`);
        } catch (error) {
          problems.push(`${file.name}: ${error instanceof Error ? error.message : 'não consegui importar.'}`);
        }
      }
    } finally {
      salesSourcesBusy = false;
      attachButton.disabled = false;
    }
    if (done.length) await loadAppSheet();
    const message = [done.length ? `Anexado: ${done.join('; ')}.` : '', problems.length ? `Não anexado: ${problems.join(' ')}` : ''].filter(Boolean).join(' ');
    if (problems.length) setError(message);
    else setInfo(message);
  }

  async function removeSalesSource(id) {
    const source = salesSources.find(item => item.id === id);
    if (!source || !window.confirm(`Remover a planilha “${source.name}” do painel? As vendas dela saem do banco. O seu arquivo original não é apagado.`)) return;
    try {
      setInfo('Removendo…');
      await salesAdminRequest('POST', '', { action: 'importSalesRemove', batchId: id });
      await loadAppSheet();
      setInfo(`Planilha “${source.name}” removida.`);
    } catch (error) {
      setError(error?.message || 'Não foi possível remover a planilha.');
    }
  }

  function populateFilters() {
    const allEntries = moduleEntries();
    const currentYear = elements.year.value;
    const years = [...new Set(allEntries.map(entry => entry.date.getFullYear()))].sort((a, b) => b - a);
    elements.year.replaceChildren(new Option('Todos os anos', ''));
    years.forEach(year => elements.year.add(new Option(String(year), String(year))));
    elements.year.value = years.includes(Number(currentYear)) ? currentYear : String(years[0] ?? '');
    elements.year.disabled = false;
    const currentMonth = elements.month.value;
    elements.month.replaceChildren(new Option('Todos os meses', ''));
    monthNames.forEach((name, index) => {
      if (allEntries.some(entry => entry.date.getMonth() === index)) {
        elements.month.add(new Option(name, String(index)));
      }
    });
    elements.month.value = allEntries.some(entry => entry.date.getMonth() === Number(currentMonth)) ? currentMonth : '';
    elements.month.disabled = false;
    const categories = [...new Set(allEntries.map(entry => entry.category))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const currentCategory = elements.category.value;
    elements.category.replaceChildren(new Option(activeModule === 'sales' ? 'Todas as regiões' : 'Todas as categorias', ''));
    categories.forEach(category => elements.category.add(new Option(category, category)));
    elements.category.value = categories.includes(currentCategory) ? currentCategory : '';
    elements.category.disabled = false;
  }

  function filteredEntries() {
    const allEntries = moduleEntries();
    const year = elements.year.value;
    const month = elements.month.value;
    const category = elements.category.value;
    const query = normalize(elements.search.value);
    return allEntries.filter(entry =>
      (!year || entry.date.getFullYear() === Number(year)) &&
      (month === '' || entry.date.getMonth() === Number(month)) &&
      (!category || entry.category === category) &&
      (activeModule !== 'sales' || !elements.paymentFilter.value || entry.paymentGroup === elements.paymentFilter.value) &&
      (!query || normalize(`${entry.description} ${entry.category} ${entry.payment} ${entry.receipt} ${entry.payee || ''} ${entry.notes}`).includes(query))
    );
  }

  // ---------- Gráficos (Apache ECharts, copiado em /vendor) ----------
  const chartTheme = { navy: '#0a1c59', logo: '#2e51c5', mist: '#91a1b2', grid: '#dde8ef', axis: '#c9d7e2', text: '#4a5878', font: 'Montserrat, system-ui, sans-serif' };
  const chartResizer = typeof ResizeObserver === 'function'
    ? new ResizeObserver(entries => entries.forEach(({ target }) => {
      const chart = window.echarts && window.echarts.getInstanceByDom(target);
      if (chart) chart.resize();
    }))
    : null;

  function escapeChartText(value) {
    return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  function chartTooltip(formatter) {
    return {
      trigger: 'axis', confine: true, axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(223, 242, 246, .7)' } },
      backgroundColor: chartTheme.navy, borderWidth: 0, padding: [8, 12],
      textStyle: { color: '#f8f8f8', fontFamily: chartTheme.font, fontSize: 13 }, formatter
    };
  }

  function clearChart(container) {
    const chart = window.echarts && window.echarts.getInstanceByDom(container);
    if (chart) {
      if (chartResizer) chartResizer.unobserve(container);
      chart.dispose();
    }
    container.replaceChildren();
    container.removeAttribute('role');
    container.removeAttribute('aria-label');
  }

  function mountChart(container, option, label) {
    if (!window.echarts) {
      clearChart(container);
      showChartEmpty(container, 'Não foi possível carregar o gráfico. Atualize a página.');
      return;
    }
    let chart = window.echarts.getInstanceByDom(container);
    if (!chart) {
      container.replaceChildren();
      chart = window.echarts.init(container, null, { renderer: 'canvas' });
      if (chartResizer) chartResizer.observe(container);
    }
    container.setAttribute('role', 'img');
    container.setAttribute('aria-label', label);
    chart.setOption({ textStyle: { fontFamily: chartTheme.font }, animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches, animationDuration: 450, animationEasing: 'cubicOut', ...option }, true);
    chart.resize();
  }

  function drawMonthly(entries) {
    const container = document.getElementById('monthlyChart');
    if (!entries.length) {
      clearChart(container);
      return showChartEmpty(container, 'Nenhum gasto no período selecionado.');
    }
    const year = elements.year.value ? Number(elements.year.value) : null;
    const totals = new Map();
    let data;
    if (elements.month.value !== '') {
      entries.forEach(entry => {
        const key = `${entry.date.getFullYear()}-${entry.date.getMonth()}-${entry.date.getDate()}`;
        totals.set(key, (totals.get(key) || 0) + entry.amount);
      });
      const month = Number(elements.month.value);
      if (year) {
        const days = new Date(year, month + 1, 0).getDate();
        data = Array.from({ length: days }, (_, day) => ({
          label: String(day + 1),
          value: totals.get(`${year}-${month}-${day + 1}`) || 0
        }));
      } else {
        const keys = [...totals.keys()].sort((a, b) => {
          const [yearA, monthA, dayA] = a.split('-').map(Number);
          const [yearB, monthB, dayB] = b.split('-').map(Number);
          return yearA - yearB || monthA - monthB || dayA - dayB;
        });
        data = keys.map(key => {
          const [entryYear, entryMonth, day] = key.split('-').map(Number);
          return { label: `${day}/${shortMonthNames[entryMonth]}`, value: totals.get(key) };
        });
      }
    } else {
      entries.forEach(entry => {
        const key = `${entry.date.getFullYear()}-${entry.date.getMonth()}`;
        totals.set(key, (totals.get(key) || 0) + entry.amount);
      });
      if (year) {
        data = shortMonthNames.map((label, month) => ({ label, value: totals.get(`${year}-${month}`) || 0 }));
      } else {
        const keys = [...totals.keys()].sort((a, b) => {
          const [yearA, monthA] = a.split('-').map(Number);
          const [yearB, monthB] = b.split('-').map(Number);
          return yearA - yearB || monthA - monthB;
        });
        data = keys.map(key => {
          const [entryYear, month] = key.split('-').map(Number);
          return { label: `${shortMonthNames[month]} ${String(entryYear).slice(-2)}`, value: totals.get(key) };
        });
      }
    }
    const subject = activeModule === 'sales' ? 'vendas' : 'despesas';
    mountChart(container, {
      grid: { left: 12, right: 8, top: 16, bottom: 4, containLabel: true },
      tooltip: chartTooltip(params => {
        const point = params[0];
        return `${escapeChartText(point.axisValueLabel)}<br><b>${money.format(point.value)}</b>`;
      }),
      xAxis: {
        type: 'category', data: data.map(item => item.label), axisTick: { show: false },
        axisLine: { lineStyle: { color: chartTheme.axis } },
        axisLabel: { color: chartTheme.text, fontSize: 11, hideOverlap: true }
      },
      yAxis: {
        type: 'value', splitNumber: 4,
        axisLabel: { color: chartTheme.text, fontSize: 11, formatter: value => compactMoney(value) },
        splitLine: { lineStyle: { color: chartTheme.grid } }
      },
      series: [{
        type: 'bar', data: data.map(item => item.value), barMaxWidth: 34,
        itemStyle: { color: chartTheme.navy, borderRadius: [6, 6, 0, 0] },
        emphasis: { itemStyle: { color: chartTheme.logo } }
      }]
    }, `Gráfico de ${subject} no período: ${data.map(item => `${item.label} ${money.format(item.value)}`).join('; ')}`);
  }

  function drawCategories(entries) {
    const container = document.getElementById('categoryChart');
    if (!entries.length) {
      clearChart(container);
      return showChartEmpty(container, 'Nenhum gasto no período selecionado.');
    }
    const totals = new Map();
    entries.forEach(entry => {
      totals.set(entry.category, (totals.get(entry.category) || 0) + entry.amount);
    });
    const data = [...totals].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 7);
    const colors = ['#0a1c59', '#1b3a8f', '#2e51c5', '#5b78d4', '#8499dc', '#9fb0e2', '#b7c3ea'];
    mountChart(container, {
      grid: { left: 12, right: 64, top: 8, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip(params => `${escapeChartText(params[0].name)}<br><b>${money.format(params[0].value)}</b>`) },
      xAxis: { type: 'value', show: false },
      yAxis: {
        type: 'category', inverse: true, data: data.map(item => item.label), axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: '#0a1c59', fontSize: 12, fontWeight: 600, width: 112, overflow: 'truncate', ellipsis: '…' }
      },
      series: [{
        type: 'bar', barWidth: 16, showBackground: true, backgroundStyle: { color: '#eef5f8', borderRadius: 8 },
        data: data.map((item, index) => ({ value: item.value, itemStyle: { color: colors[index % colors.length], borderRadius: 8 } })),
        label: { show: true, position: 'right', color: chartTheme.text, fontSize: 11, fontWeight: 700, formatter: ({ value }) => compactMoney(value) }
      }]
    }, `${activeModule === 'sales' ? 'Vendas por região' : 'Gastos por categoria'}: ${data.map(item => `${item.label} ${money.format(item.value)}`).join('; ')}`);
  }

  function showChartEmpty(container, text) {
    const message = document.createElement('div');
    message.className = 'chart-empty';
    message.textContent = text;
    container.append(message);
  }

  function compactMoney(amount) {
    if (amount >= 1_000_000) return `R$ ${(amount / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;
    if (amount >= 10_000) return `R$ ${(amount / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil`;
    if (amount >= 1_000) return `R$ ${(amount / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
    return `R$ ${number.format(amount)}`;
  }

  function updateTable(entries) {
    const allEntries = moduleEntries();
    const isSales = activeModule === 'sales';
    const pageSize = Number(elements.pageSize.value);
    const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    const startIndex = (currentPage - 1) * pageSize;
    const visible = entries.slice(startIndex, startIndex + pageSize);
    const headers = activeModule === 'sales'
      ? ['Data', 'Endereço', 'Bairro', 'Pagamento', 'Valor da venda', 'Planilha']
      : ['Data', 'Descrição', 'Categoria', 'Pagamento', 'Valor', 'Comprovante', 'Ações'];
    const headerRow = document.getElementById('tableHeaders');
    headerRow.replaceChildren();
    headers.forEach((label, index) => {
      const cell = document.createElement('th');
      cell.textContent = label;
      if (label === 'Ações') {
        cell.textContent = '';
        const hidden = document.createElement('span');
        hidden.className = 'sr-only';
        hidden.textContent = label;
        cell.append(hidden);
      }
      if (index === 4) cell.className = 'amount';
      headerRow.append(cell);
    });
    elements.rows.replaceChildren();
    elements.pagination.hidden = !allEntries.length;
    elements.previousPage.disabled = currentPage <= 1;
    elements.nextPage.disabled = currentPage >= totalPages;
    elements.pageStatus.textContent = `Página ${currentPage} de ${totalPages}`;
    if (!visible.length) {
      const row = elements.rows.insertRow();
      const cell = row.insertCell();
      cell.colSpan = headers.length;
      cell.className = 'empty-row';
      cell.textContent = allEntries.length ? 'Nenhum registro corresponde aos filtros.' : activeModule === 'sales'
        ? 'As vendas do app e das planilhas anexadas aparecem aqui.'
        : 'Nenhuma despesa ainda. Use “Nova despesa” ou importe a planilha.';
    } else if (!isSales) {
      duplicateCache = null;
      visible.forEach(entry => renderExpenseRow(entry));
    } else {
      visible.forEach(entry => {
        const row = elements.rows.insertRow();
        const date = row.insertCell();
        date.textContent = entry.date.toLocaleDateString('pt-BR');
        const description = row.insertCell();
        description.textContent = activeModule === 'sales' ? entry.address || '—' : entry.description || '—';
        const category = row.insertCell();
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = entry.category;
        category.append(badge);
        const paymentCell = row.insertCell();
        paymentCell.textContent = entry.paymentGroup || entry.payment || '—';
        if (entry.paymentGroup && entry.payment && entry.payment !== entry.paymentGroup) {
          const original = document.createElement('small');
          original.className = 'expense-row-meta';
          original.textContent = entry.payment;
          paymentCell.append(original);
        }
        const amount = row.insertCell();
        amount.className = 'amount';
        amount.textContent = money.format(entry.amount);
        const receipt = row.insertCell();
        if (isSales) {
          receipt.textContent = entry.source;
        } else if (/^https?:\/\//i.test(entry.receipt)) {
          const link = document.createElement('a');
          link.className = 'receipt-link';
          link.href = entry.receipt;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'Abrir comprovante';
          receipt.append(link);
        } else {
          receipt.textContent = entry.receipt || '—';
        }
      });
    }
    const itemLabel = isSales
      ? entries.length === 1 ? 'venda' : 'vendas'
      : entries.length === 1 ? 'lançamento' : 'lançamentos';
    const emptyFilterMessage = isSales
      ? 'Nenhuma venda corresponde aos filtros.'
      : 'Nenhum lançamento corresponde aos filtros.';
    const emptyDataMessage = isSales ? 'Nenhuma venda carregada' : 'Nenhum lançamento carregado';
    elements.count.textContent = entries.length
      ? `Exibindo ${number.format(startIndex + 1)}–${number.format(startIndex + visible.length)} de ${number.format(entries.length)} ${itemLabel}`
      : allEntries.length ? emptyFilterMessage : emptyDataMessage;
  }

  // Inadimplentes: vendas Á RECEBER agrupadas por endereço, com total e há quantos dias a mais antiga está em aberto.
  function joinWeekdayNames(days) {
    if (days.length < 2) return days[0] || '—';
    return `${days.slice(0, -1).join(', ')} e ${days[days.length - 1]}`;
  }

  function renderSalesWeekdayAnalysis(entries) {
    elements.weekdayPanel.hidden = activeModule !== 'sales';
    if (elements.weekdayPanel.hidden) return;

    const bestDayLabel = document.getElementById('busiestWeekdays');
    const bestDayCount = document.getElementById('busiestWeekdayCount');
    const leastDayLabel = document.getElementById('quietestWeekdays');
    const leastDayCount = document.getElementById('quietestWeekdayCount');
    if (!entries.length) {
      clearChart(elements.weekdayChart);
      bestDayLabel.textContent = '—';
      bestDayCount.textContent = 'Sem vendas no período';
      leastDayLabel.textContent = '—';
      leastDayCount.textContent = 'Sem vendas no período';
      const empty = document.createElement('div');
      empty.className = 'chart-empty';
      empty.textContent = 'Ajuste os filtros ou anexe uma planilha de vendas para ver a frequência.';
      elements.weekdayChart.append(empty);
      return;
    }

    const counts = new Map(weekdayNames.map(({ index }) => [index, 0]));
    entries.forEach(entry => {
      const weekday = entry.date.getDay();
      counts.set(weekday, counts.get(weekday) + 1);
    });
    const maximum = Math.max(...counts.values());
    const minimum = Math.min(...counts.values());
    const busiestDays = weekdayNames.filter(({ index }) => counts.get(index) === maximum);
    const quietestDays = weekdayNames.filter(({ index }) => counts.get(index) === minimum);
    bestDayLabel.textContent = joinWeekdayNames(busiestDays.map(({ name }) => name));
    bestDayCount.textContent = `${number.format(maximum)} ${maximum === 1 ? 'venda' : 'vendas'} no período`;
    leastDayLabel.textContent = joinWeekdayNames(quietestDays.map(({ name }) => name));
    leastDayCount.textContent = `${number.format(minimum)} ${minimum === 1 ? 'venda' : 'vendas'} no período`;

    mountChart(elements.weekdayChart, {
      grid: { left: 12, right: 8, top: 16, bottom: 4, containLabel: true },
      tooltip: chartTooltip(params => {
        const count = params[0].value;
        return `${escapeChartText(params[0].name)}<br><b>${number.format(count)} ${count === 1 ? 'venda' : 'vendas'}</b>`;
      }),
      xAxis: {
        type: 'category', data: weekdayNames.map(({ name }) => name.replace('-feira', '')), axisTick: { show: false },
        axisLine: { lineStyle: { color: chartTheme.axis } },
        axisLabel: { color: chartTheme.text, fontSize: 11, interval: 0, hideOverlap: true }
      },
      yAxis: {
        type: 'value', minInterval: 1, splitNumber: 4,
        axisLabel: { color: chartTheme.text, fontSize: 11 }, splitLine: { lineStyle: { color: chartTheme.grid } }
      },
      series: [{
        type: 'bar', barMaxWidth: 44, label: { show: true, position: 'top', color: chartTheme.navy, fontSize: 12, fontWeight: 700 },
        data: weekdayNames.map(({ index }) => {
          const count = counts.get(index);
          const color = count === maximum ? chartTheme.navy : count === minimum ? chartTheme.mist : '#5b78d4';
          return { value: count, itemStyle: { color, borderRadius: [6, 6, 0, 0] } };
        })
      }]
    }, `Vendas por dia da semana: ${weekdayNames.map(({ index, name }) => `${name} ${number.format(counts.get(index))}`).join('; ')}`);
  }

  function render() {
    const entries = filteredEntries();
    const allEntries = moduleEntries();
    const total = entries.reduce((sum, entry) => sum + entry.amount, 0);
    const months = new Set(entries.map(entry => `${entry.date.getFullYear()}-${entry.date.getMonth()}`)).size;
    const categories = new Map();
    const addresses = new Map();
    entries.forEach(entry => {
      const category = categories.get(entry.category) || { count: 0, amount: 0 };
      category.count += 1;
      category.amount += entry.amount;
      categories.set(entry.category, category);
      if (activeModule === 'sales') {
        const key = normalize(entry.address);
        const address = addresses.get(key) || { label: entry.address, count: 0, amount: 0 };
        address.count += 1;
        address.amount += entry.amount;
        addresses.set(key, address);
      }
    });
    const top = [...categories].sort((a, b) => b[1].amount - a[1].amount)[0];
    const sortedAddresses = [...addresses.values()].sort((a, b) => b.count - a.count);
    const topAddress = sortedAddresses.find(address => /\d/.test(address.label)) || sortedAddresses[0];
    const receipts = activeModule === 'sales' ? entries.filter(entry => entry.receipt).length : entries.filter(hasExpenseReceipt).length;
    document.getElementById('totalValue').textContent = money.format(total);
    document.getElementById('totalSub').textContent = `${number.format(entries.length)} ${activeModule === 'sales' ? entries.length === 1 ? 'venda registrada' : 'vendas registradas' : entries.length === 1 ? 'gasto registrado' : 'gastos registrados'}`;
    document.getElementById('averageValue').textContent = money.format(months ? total / months : 0);
    document.getElementById('averageSub').textContent = `Em ${number.format(months)} ${months === 1 ? 'mês com registro' : 'meses com registros'}`;
    const topValue = document.getElementById('topCategory');
    topValue.classList.toggle('kpi-value-address', activeModule === 'sales');
    topValue.textContent = activeModule === 'sales'
      ? topAddress ? topAddress.label : '—'
      : top ? top[0] : '—';
    topValue.title = activeModule === 'sales' && topAddress ? topAddress.label : '';
    document.getElementById('topCategorySub').textContent = activeModule === 'sales'
      ? topAddress ? `${number.format(topAddress.count)} compras · ${money.format(topAddress.amount)}` : 'Maior quantidade de compras'
      : top ? `${money.format(top[1].amount)} no período` : 'Maior soma no período';
    document.getElementById('receiptSub').textContent = activeModule === 'sales'
      ? top ? `${money.format(top[1].amount)} em vendas · ${number.format(top[1].count)} compras` : 'Região das vendas'
      : allEntries.length
        ? `${number.format(entries.length - receipts)} ${entries.length - receipts === 1 ? 'sem comprovante' : 'sem comprovantes'} no filtro`
        : 'Arquivos anexados';
    document.getElementById('topCategoryLabel').textContent = activeModule === 'sales' ? 'Endereço com mais compras' : 'Categoria principal';
    document.getElementById('receiptLabel').textContent = activeModule === 'sales' ? 'Região principal' : 'Comprovantes vinculados';
    document.getElementById('receiptValue').textContent = activeModule === 'sales'
      ? top ? top[0] : '—'
      : allEntries.length ? `${number.format(receipts)} / ${number.format(entries.length)}` : '—';
    const yearText = elements.year.value || 'Todos os anos';
    const monthText = elements.month.value === '' ? '' : ` · ${monthNames[Number(elements.month.value)]}`;
    elements.period.textContent = `${activeModule === 'sales' ? 'Vendas' : 'Despesas'} · ${yearText}${monthText}${elements.category.value ? ` · ${elements.category.value}` : ''}`;
    document.getElementById('monthlyTitle').textContent = elements.month.value === ''
      ? `Evolução mensal de ${activeModule === 'sales' ? 'vendas' : 'despesas'}`
      : `Evolução diária · ${monthNames[Number(elements.month.value)]}`;
    document.getElementById('monthlySubtitle').textContent = 'Total no período selecionado';
    document.getElementById('categoryTitle').textContent = activeModule === 'sales' ? 'Vendas por região' : 'Gastos por categoria';
    document.getElementById('categorySubtitle').textContent = activeModule === 'sales' ? 'Regiões com maior valor vendido' : 'Categorias com maior participação';
    document.getElementById('tableTitle').textContent = activeModule === 'sales' ? 'Vendas registradas' : 'Lançamentos de despesas';
    document.getElementById('tableSubtitle').textContent = activeModule === 'sales'
      ? 'Vendas do app dos funcionários e das planilhas anexadas.'
      : expenseParcelsError
        ? `Despesas lançadas, avisos pagos e notas de entrada. ${expenseParcelsError}`
        : 'Despesas lançadas aqui, avisos de contas pagos e parcelas das notas de entrada.';
    if (activeModule === 'expenses') renderExpenseReceipts(entries);
    renderSalesWeekdayAnalysis(entries);
    drawMonthly(entries);
    drawCategories(entries);
    updateTable(entries);
  }

  function syncModule() {
    const isSales = activeModule === 'sales';
    const hasData = moduleEntries().length > 0;
    currentPage = 1;
    elements.chartGrid.classList.toggle('sales-view', isSales);
    elements.categoryPanel.hidden = isSales;
    elements.pageSize.disabled = !hasData;
    elements.uploadLabel.textContent = 'Importar planilha';
    document.getElementById('welcome').hidden = isSales;
    expense.subbar.hidden = isSales;
    elements.paymentFilterField.hidden = !isSales;
    document.getElementById('salesReceivablesPanel').hidden = !isSales;
    if (!isSales) elements.paymentFilter.value = '';
    if (isSales) {
      expense.form.hidden = true;
      expense.categoriesPanel.hidden = true;
      setExpenseTab('entries', false);
    }
    elements.input.accept = '.xlsx,.xls,.csv';
    elements.search.disabled = !hasData;
    elements.category.options[0].textContent = isSales ? 'Todas as regiões' : 'Todas as categorias';
    elements.search.placeholder = isSales ? 'Buscar endereço ou região' : 'Buscar descrição ou comprovante';
    document.getElementById('footerHint').textContent = isSales
      ? 'Vendas do app dos funcionários e das planilhas anexadas.'
      : 'Importar planilha aceita a aba “Lançamentos” do modelo Controle_Gastos_WhatsApp.xlsx.';
    populateFiltersForActiveModule();
    render();
  }

  function populateFiltersForActiveModule() {
    if (moduleEntries().length) {
      populateFilters();
      return;
    }
    elements.year.replaceChildren(new Option('Ano', ''));
    elements.month.replaceChildren(new Option('Todos os meses', ''));
    elements.category.replaceChildren(new Option(activeModule === 'sales' ? 'Todas as regiões' : 'Todas as categorias', ''));
    elements.year.disabled = true;
    elements.month.disabled = true;
    elements.category.disabled = true;
  }

  // ---------- Lucro mensal ----------
  // Junta as vendas (app + planilhas anexadas, as mesmas da tela Vendas) e as despesas
  // (as mesmas de Despesas: lançadas, avisos pagos e parcelas das notas de entrada).
  // O cálculo mora em profit.js (dados puros, com testes). Aqui só entram os dados do painel e a tela.
  const profitState = { loading: false, group: '' };
  const NO_GROUP_LABEL = 'Sem grupo';

  function profitMonthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  function profitMonthLabel(key, short = false) {
    const [year, month] = key.split('-').map(Number);
    return short ? `${shortMonthNames[month - 1]}/${String(year).slice(-2)}` : `${monthNames[month - 1]} de ${year}`;
  }

  function shiftMonthKey(key, delta) {
    const [year, month] = key.split('-').map(Number);
    const date = new Date(year, month - 1 + delta, 1);
    return profitMonthKey(date);
  }

  const roundMoney = value => Math.round(value * 100) / 100;

  // Itens de uma venda para o lucro: os do banco ou, nas planilhas anexadas (formato antigo, só gelo e água), montados das colunas.
  function profitSaleItems(entry) {
    if (Array.isArray(entry.items)) return entry.items;
    const items = [];
    if (Number.isFinite(entry.iceQty) && entry.iceQty > 0) {
      items.push({ key: 'gelo-5kg', qty: entry.iceQty, total: Number.isFinite(entry.iceAmount) ? entry.iceAmount : entry.amount });
    }
    if (Number.isFinite(entry.waterQty) && entry.waterQty > 0) {
      const iceTotal = items.length ? items[0].total : 0;
      items.push({ key: 'galao-20l', qty: entry.waterQty, total: entry.waterAmount > 0 ? entry.waterAmount : Math.max(0, roundMoney(entry.amount - iceTotal)) });
    }
    return items;
  }

  // Totais por mês: { 'AAAA-MM': {...} } (ver profit.js).
  function profitMonths() {
    const sales = [];
    datasets.sales.forEach(entry => {
      if (!(entry.date instanceof Date) || Number.isNaN(entry.date.getTime())) return;
      sales.push({ monthKey: profitMonthKey(entry.date), amount: entry.amount, items: profitSaleItems(entry) });
    });
    const expenses = [];
    [...datasets.expenses, ...derivedExpenses()].forEach(entry => {
      if (!(entry.date instanceof Date) || Number.isNaN(entry.date.getTime())) return;
      expenses.push({
        monthKey: profitMonthKey(entry.date),
        amount: Number(entry.amount) || 0,
        category: entry.category,
        description: entry.description,
        allocation: entry.allocation
      });
    });
    return ProfitCalc.profitMonths({ sales, expenses, categoryAllocations });
  }

  const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const unitCount = (count, product) => ProfitCalc.unitText(count, product);

  const emptyProfitMonth = key => ProfitCalc.emptyMonth(key);

  function renderProfitMonthOptions(months) {
    const select = document.getElementById('profitMonth');
    const current = profitMonthKey(new Date());
    const keys = [...new Set([current, ...months.keys()])].sort().reverse();
    const kept = select.value || current;
    select.replaceChildren(...keys.map(key => new Option(profitMonthLabel(key), key)));
    select.value = keys.includes(kept) ? kept : current;
    return select.value;
  }

  function profitLines(container, lines) {
    container.replaceChildren();
    lines.forEach(([label, value, className]) => {
      const row = document.createElement('div');
      if (className) row.className = className;
      const term = document.createElement('dt');
      term.textContent = label;
      const detail = document.createElement('dd');
      detail.textContent = value;
      row.append(term, detail);
      container.append(row);
    });
  }

  const deltaPercent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' });
  const deltaPoints = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
  const hasProfitData = item => Boolean(item && (item.saleCount || item.expenseCount));

  // Variação de um card contra o mês anterior. kind 'money' mostra valor e %, 'points' mostra pontos percentuais.
  // higherIsBetter define a cor: em despesas, subir é ruim. Sem mês anterior com dados, mostra "—".
  function profitDelta(item, previous, field, { kind = 'money', higherIsBetter = true } = {}) {
    const label = monthNames[Number(shiftMonthKey(item.key, -1).split('-')[1]) - 1].toLowerCase();
    const current = item[field];
    const before = previous ? previous[field] : null;
    if (!hasProfitData(item) || !hasProfitData(previous) || current === null || before === null) {
      return { text: `— vs.\u00a0${label}`, tone: 'neutral', title: `Sem dados de ${label} para comparar.` };
    }
    const change = kind === 'points' ? (current - before) * 100 : roundMoney(current - before);
    if (Math.abs(change) < (kind === 'points' ? 0.05 : 0.005)) return { text: `Sem variação vs.\u00a0${label}`, tone: 'neutral', title: '' };
    const tone = (change > 0) === higherIsBetter ? 'good' : 'bad';
    const arrow = change > 0 ? '▲' : '▼';
    if (kind === 'points') return { text: `${arrow} ${deltaPoints.format(change).replace('-', '−')} p.p. vs.\u00a0${label}`, tone, title: '' };
    const sign = change > 0 ? '+' : '−';
    const base = Math.abs(before);
    const ratio = change / base;
    const share = base > 0 ? ` (${Math.abs(ratio) < 0.005 ? `${ratio > 0 ? '+' : '−'}<1%` : deltaPercent.format(ratio).replace('-', '−')})` : '';
    return { text: `${arrow} ${sign}${money.format(Math.abs(change))}${share} vs.\u00a0${label}`, tone, title: '' };
  }

  function setProfitDelta(id, delta) {
    const node = document.getElementById(id);
    node.textContent = delta.text;
    node.title = delta.title;
    node.className = `kpi-delta delta-${delta.tone}`;
  }

  function profitMarginStatus(margin) {
    if (marginTarget === null || margin === null) return null;
    const gap = (margin - marginTarget) * 100;
    return { below: margin < marginTarget, gap };
  }

  const DESTINATION_LABELS = { general: 'Despesa geral', shared: 'Rateado entre os produtos' };
  function destinationLabel(to) {
    if (DESTINATION_LABELS[to]) return DESTINATION_LABELS[to];
    const key = String(to).slice(ProfitCalc.PRODUCT_PREFIX.length);
    const product = productsState.list.find(candidate => candidate.key === key);
    return `Só ${product ? product.name : key}`;
  }

  function renderProfit() {
    const page = document.getElementById('profitPage');
    if (page.hidden) return;
    if (!productsState.loaded && !productsState.loading) loadProducts().then(renderProfit).catch(() => {});
    const months = profitMonths();
    const key = renderProfitMonthOptions(months);
    const item = months.get(key) || emptyProfitMonth(key);
    const isCurrent = key === profitMonthKey(new Date());
    const set = (id, text) => { document.getElementById(id).textContent = text; };

    // Avisos: planilha ainda carregando, com erro, vendas sem produto ou custo sem produto para ratear.
    const notices = [];
    if (profitState.loading) notices.push('Lendo as vendas… os números podem mudar em instantes.');
    else if (!appSheet.loaded && salesApp.sheetStatus.textContent) notices.push(`As vendas do app não entraram: ${salesApp.sheetStatus.textContent}`);
    if (profitState.targetError) notices.push(profitState.targetError);
    const noValueBills = bills.filter(bill => bill.paid_at && billPaidAmount(bill) === null && !billLinkedExpense(bill) && billPaidDate(bill).startsWith(key));
    if (noValueBills.length) {
      notices.push(`${number.format(noValueBills.length)} ${noValueBills.length === 1 ? 'conta paga está sem valor' : 'contas pagas estão sem valor'} em ${profitMonthLabel(key)} e entra${noValueBills.length === 1 ? '' : 'm'} como R$ 0,00 no lucro (${noValueBills.slice(0, 3).map(bill => bill.title).join(', ')}${noValueBills.length > 3 ? '…' : ''}). Informe o valor em Contas a pagar.`);
    }
    if (isCurrent) notices.push('Mês em andamento: o resultado ainda vai mudar até o fim do mês.');
    if (item.noDetailCount) {
      notices.push(`${number.format(item.noDetailCount)} ${item.noDetailCount === 1 ? 'venda está' : 'vendas estão'} sem o detalhe dos produtos (${money.format(item.noDetailSales)}), por exemplo de planilha anexada sem as colunas de quantidade. Elas entram nos totais, mas ficam de fora do custo e do equilíbrio de cada produto.`);
    }
    if (Math.abs(item.itemsGap) >= 0.01) {
      notices.push(`Em algumas vendas a soma dos itens difere do total da venda (${money.format(Math.abs(item.itemsGap))} ${item.itemsGap > 0 ? 'a mais no total' : 'a mais nos itens'}), por exemplo em planilha anexada. A receita por produto usa os itens; as vendas do mês usam o total.`);
    }
    if (item.sharedUnallocated > 0) {
      notices.push(`${money.format(item.sharedUnallocated)} de custo não foi para nenhum produto: o produto escolhido não vendeu no mês, ou nenhum produto foi vendido. Ele entra no custo variável da empresa.`);
    }
    const notice = document.getElementById('profitNotice');
    notice.hidden = !notices.length;
    notice.replaceChildren(...notices.map(text => {
      const line = document.createElement('span');
      line.textContent = text;
      return line;
    }));

    // Resultado do mês.
    const profitNode = document.getElementById('profitValue');
    profitNode.textContent = item.saleCount || item.expenseCount ? money.format(item.profit) : '—';
    profitNode.classList.toggle('profit-negative', item.profit < 0);
    set('profitValueSub', item.saleCount || item.expenseCount
      ? `${money.format(item.sales)} − ${money.format(item.expenses)}`
      : `Sem vendas nem despesas em ${profitMonthLabel(key)}`);
    const marginNode = document.getElementById('profitMargin');
    marginNode.textContent = item.margin === null ? '—' : percent.format(item.margin);
    marginNode.classList.toggle('profit-negative', item.margin !== null && item.margin < 0);
    const status = profitMarginStatus(item.margin);
    set('profitMarginSub', marginTarget === null ? 'Lucro ÷ vendas · sem meta definida'
      : status ? `Meta ${percent.format(marginTarget)}: ${deltaPoints.format(Math.abs(status.gap)).replace('+', '')} p.p. ${status.below ? 'abaixo' : 'acima'}`
        : `Meta ${percent.format(marginTarget)} · sem vendas no mês`);
    const marginCard = marginNode.closest('.kpi');
    marginCard.classList.toggle('margin-below-target', Boolean(status && status.below));
    marginCard.classList.toggle('margin-above-target', Boolean(status && !status.below));
    const targetInput = document.getElementById('profitTarget');
    if (document.activeElement !== targetInput) targetInput.value = marginTarget === null ? '' : String(roundMoney(marginTarget * 100));

    const previous = months.get(shiftMonthKey(key, -1));
    setProfitDelta('profitValueDelta', profitDelta(item, previous, 'profit'));
    setProfitDelta('profitMarginDelta', profitDelta(item, previous, 'margin', { kind: 'points' }));
    setProfitDelta('profitSalesDelta', profitDelta(item, previous, 'sales'));
    setProfitDelta('profitExpensesDelta', profitDelta(item, previous, 'expenses', { higherIsBetter: false }));
    set('profitSales', money.format(item.sales));
    set('profitSalesSub', `${number.format(item.saleCount)} ${item.saleCount === 1 ? 'venda' : 'vendas'}`);
    set('profitExpenses', money.format(item.expenses));
    set('profitExpensesSub', `${number.format(item.expenseCount)} ${item.expenseCount === 1 ? 'lançamento' : 'lançamentos'}`);

    renderProfitProducts(item);

    // Custos do mês: o que é variável (vai para os produtos) e o que é despesa geral.
    const variableLines = item.costLines.filter(line => line.to !== ProfitCalc.GENERAL);
    profitLines(document.getElementById('profitCostLines'), [
      ...(variableLines.length ? variableLines.map(line => [`${line.category} · ${destinationLabel(line.to)}`, money.format(line.amount)]) : [['Sem custos variáveis no mês', '—']]),
      ['Custo variável (vai para os produtos)', money.format(item.variable), 'profit-line-total'],
      ['Despesas gerais (fixas)', money.format(item.fixedTotal), 'profit-line-total']
    ]);
    set('profitVariable', item.sales > 0 || item.variable > 0 ? money.format(item.variable) : '—');
    set('profitVariableSub', item.variableRatio === null
      ? 'Sem vendas no mês.'
      : `${percent.format(item.variableRatio)} das vendas do mês.`);
    set('profitCostNote', 'Cada categoria tem um destino (em Configurações › Financeiro › Destino dos custos): rateado entre os produtos, direto num produto ou despesa geral. Sem escolha, matéria-prima, embalagem e energia são rateadas, e o resto é despesa geral.');

    // Ponto de equilíbrio da empresa, em reais.
    profitLines(document.getElementById('profitBreakEvenLines'), [
      ['Mão de obra', money.format(item.labor)],
      ['Outras despesas fixas', money.format(item.fixed)],
      ['Despesas fixas (total)', money.format(item.fixedTotal), 'profit-line-total'],
      ['Custo variável ÷ vendas', item.variableRatio === null ? '—' : percent.format(item.variableRatio)],
      ['Sobra de cada R$ 1,00 vendido', item.variableRatio === null ? '—' : money.format(Math.max(0, 1 - item.variableRatio)), 'profit-line-total']
    ]);
    const breakEvenNode = document.getElementById('profitBreakEven');
    breakEvenNode.classList.toggle('profit-negative', item.breakEvenSales === Infinity);
    breakEvenNode.textContent = item.breakEvenSales === null ? '—'
      : item.breakEvenSales === Infinity ? 'Não fecha'
        : `${money.format(item.breakEvenSales)}/mês`;
    set('profitBreakEvenSub', item.breakEvenSales === null
      ? 'Precisa de vendas no mês.'
      : item.breakEvenSales === Infinity
        ? (item.fixedTotal > 0
          ? 'O custo variável é igual ou maior que as vendas: nenhuma quantidade paga as despesas fixas.'
          : 'O custo variável é igual ou maior que as vendas: o mês fecha no prejuízo mesmo sem despesas fixas.')
        : `${money.format(item.fixedTotal)} ÷ (1 − ${percent.format(item.variableRatio)}). Vale para o mix de produtos vendido neste mês.`);
    const meter = document.getElementById('profitMeter');
    meter.hidden = !(Number.isFinite(item.breakEvenSales) && item.breakEvenSales > 0);
    if (!meter.hidden) {
      const share = item.sales / item.breakEvenSales;
      document.getElementById('profitMeterFill').style.width = `${Math.min(100, share * 100)}%`;
      meter.classList.toggle('reached', share >= 1);
      set('profitMeterText', share >= 1
        ? `${money.format(item.sales)} vendidos: ${money.format(item.sales - item.breakEvenSales)} acima do equilíbrio.`
        : `${money.format(item.sales)} vendidos: faltam ${money.format(item.breakEvenSales - item.sales)} para o equilíbrio.`);
    }

    renderProfitHistory(months, key);
  }

  // Bloco "Por produto": uma linha por produto vendido no mês, com filtro por grupo.
  function renderProfitProducts(item) {
    const groupField = document.getElementById('profitGroupField');
    const groupSelect = document.getElementById('profitGroup');
    const groups = [...new Set(item.products.map(product => product.group || NO_GROUP_LABEL))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const hasGroups = item.products.some(product => product.group);
    groupField.hidden = !hasGroups;
    if (!hasGroups || !groups.includes(profitState.group)) profitState.group = '';
    groupSelect.replaceChildren(new Option('Todos os grupos', ''), ...groups.map(group => new Option(group, group)));
    groupSelect.value = profitState.group;

    const shown = item.products.filter(product => !profitState.group || (product.group || NO_GROUP_LABEL) === profitState.group);
    const body = document.getElementById('profitProductsBody');
    const foot = document.getElementById('profitProductsFoot');
    body.replaceChildren();
    foot.replaceChildren();
    if (!shown.length) {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = 9;
      cell.className = 'empty-row';
      cell.textContent = item.products.length ? 'Nenhum produto neste grupo.' : 'Nenhum produto vendido com detalhe neste mês.';
      return;
    }
    const money2 = value => (value === null ? '—' : money.format(value));
    shown.forEach(product => {
      const row = body.insertRow();
      const cell = (text, className) => {
        const node = row.insertCell();
        node.textContent = text;
        if (className) node.className = className;
        return node;
      };
      cell(product.name);
      cell(unitCount(product.qty, product), 'amount');
      cell(money.format(product.revenue), 'amount');
      cell(money.format(product.cost), 'amount');
      cell(`${money2(product.unitCost)}`, 'amount');
      cell(money2(product.avgPrice), 'amount');
      cell(money2(product.spread), `amount${product.spread !== null && product.spread < 0 ? ' profit-negative' : ''}`);
      cell(product.margin === null ? '—' : percent.format(product.margin), `amount${product.margin !== null && product.margin < 0 ? ' profit-negative' : ''}`);
      cell(product.breakEven === null ? '—' : product.breakEven === Infinity ? 'Não fecha' : unitCount(product.breakEven, product), 'amount');
    });
    // Sem filtro de grupo, a tabela fecha com os totais do mês (as vendas sem produto entram na receita).
    const wholeMonth = !profitState.group;
    if (wholeMonth && item.noDetailCount) {
      const row = body.insertRow();
      const label = row.insertCell();
      label.textContent = `Sem produto (${number.format(item.noDetailCount)} ${item.noDetailCount === 1 ? 'venda' : 'vendas'})`;
      label.title = 'Vendas sem o detalhe dos produtos: entram nos totais, mas não no custo de nenhum produto.';
      const soldCell = row.insertCell();
      soldCell.className = 'amount';
      soldCell.textContent = '—';
      const revenueCell = row.insertCell();
      revenueCell.className = 'amount';
      revenueCell.textContent = money.format(item.noDetailSales);
      for (let n = 0; n < 6; n += 1) {
        const dash = row.insertCell();
        dash.className = 'amount';
        dash.textContent = '—';
      }
    }
    const revenue = wholeMonth ? item.sales : shown.reduce((sum, product) => sum + product.revenue, 0);
    const cost = wholeMonth ? item.variable : shown.reduce((sum, product) => sum + product.cost, 0);
    const totalRow = foot.insertRow();
    const totalCell = (text, className, span, label) => {
      const node = totalRow.insertCell();
      node.textContent = text;
      if (className) node.className = className;
      if (span) node.colSpan = span;
      if (label) node.dataset.label = label;
    };
    totalCell(wholeMonth ? 'Total do mês' : `Total de ${profitState.group}`, '', 2);
    totalCell(money.format(revenue), 'amount', 0, 'Receita');
    totalCell(money.format(cost), 'amount', 0, 'Custo');
    totalCell('', '', 2);
    totalCell('', '', 1);
    totalCell(revenue > 0 ? percent.format((revenue - cost) / revenue) : '—', 'amount', 0, 'Margem');
    totalCell('', '');
    document.getElementById('profitProductsNote').textContent = 'Custo = despesas apontadas para o produto + a parte rateada. Sobra = preço médio − custo por unidade. Equilíbrio = a parte das despesas gerais que cabe ao produto (pela fatia da receita) ÷ sobra por unidade.';
  }

  // "Destino dos custos": o que cada categoria de despesa é para o Lucro mensal.
  function profitAllocationCategories() {
    const names = [...expenseCategories];
    [...datasets.expenses, ...derivedExpenses()].forEach(entry => {
      if (entry.category && !names.some(name => normalize(name) === normalize(entry.category))) names.push(entry.category);
    });
    return names;
  }

  function allocationRuleFor(category) {
    const wanted = normalize(category);
    const name = Object.keys(categoryAllocations).find(candidate => normalize(candidate) === wanted);
    return name ? { name, rule: categoryAllocations[name] } : null;
  }

  async function saveCategoryAllocation(category, rule) {
    const status = document.getElementById('profitAllocationStatus');
    if (!isSafeAllocationKey(category)) {
      status.textContent = 'Esse nome de categoria não pode receber um destino.';
      return;
    }
    status.textContent = 'Salvando…';
    try {
      await saveExpenseChange(() => {
        const found = allocationRuleFor(category);
        if (found) delete categoryAllocations[found.name];
        if (rule) categoryAllocations[category] = rule;
      });
      status.textContent = 'Destino salvo. O Lucro mensal já usa o novo destino.';
    } catch (error) {
      status.textContent = error.message || 'Não foi possível salvar o destino.';
    }
    renderProfit();
    renderProfitAllocations();
  }

  function renderProfitAllocations() {
    const body = document.getElementById('profitAllocationBody');
    if (!body) return;
    // Não redesenha enquanto a pessoa digita um percentual.
    if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    const products = productsState.list.filter(product => product.active);
    // O redesenho troca os controles; guarda qual tinha o foco para devolvê-lo ao novo.
    const focused = body.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    body.replaceChildren();
    profitAllocationCategories().forEach(category => {
      const found = allocationRuleFor(category);
      const current = found ? found.rule.to : '';
      const row = body.insertRow();
      row.insertCell().textContent = category;
      const defaultTo = ProfitCalc.destinationOf({ category }, {}).to;
      const selectCell = row.insertCell();
      const select = document.createElement('select');
      select.setAttribute('aria-label', `Destino do custo da categoria ${category}`);
      select.add(new Option(`Padrão (${DESTINATION_LABELS[defaultTo].toLowerCase()})`, ''));
      select.add(new Option(DESTINATION_LABELS.shared, ProfitCalc.SHARED));
      select.add(new Option(DESTINATION_LABELS.general, ProfitCalc.GENERAL));
      products.forEach(product => select.add(new Option(`Só ${product.name}`, `${ProfitCalc.PRODUCT_PREFIX}${product.key}`)));
      if (current.startsWith(ProfitCalc.PRODUCT_PREFIX) && ![...select.options].some(option => option.value === current)) select.add(new Option(destinationLabel(current), current));
      select.value = current;
      select.addEventListener('change', () => saveCategoryAllocation(category, select.value ? { to: select.value } : null));
      selectCell.append(select);

      const splitCell = row.insertCell();
      if (current === ProfitCalc.SHARED && products.length > 1) {
        const split = (found.rule.split) || {};
        const group = document.createElement('div');
        group.className = 'profit-split';
        products.forEach(product => {
          const label = document.createElement('label');
          label.append(`${product.name} `);
          const input = document.createElement('input');
          input.type = 'text';
          input.inputMode = 'decimal';
          input.size = 4;
          input.placeholder = 'auto';
          input.value = split[product.key] ? String(split[product.key]).replace('.', ',') : '';
          input.dataset.key = product.key;
          input.setAttribute('aria-label', `Percentual de ${category} para ${product.name}`);
          input.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); group.querySelector('button').click(); }
          });
          label.append(input, ' %');
          group.append(label);
        });
        const apply = document.createElement('button');
        apply.type = 'button';
        apply.className = 'button';
        apply.textContent = 'Aplicar';
        apply.setAttribute('aria-label', `Aplicar a divisão do rateio de ${category}`);
        apply.addEventListener('click', () => {
          const next = {};
          let total = 0;
          let invalid = false;
          group.querySelectorAll('input').forEach(input => {
            const text = input.value.trim().replace(',', '.');
            input.removeAttribute('aria-invalid');
            if (!text) return;
            const value = Number(text);
            if (!Number.isFinite(value) || value <= 0 || value > 100) { invalid = true; input.setAttribute('aria-invalid', 'true'); }
            else { next[input.dataset.key] = value; total += value; }
          });
          const status = document.getElementById('profitAllocationStatus');
          if (invalid) { status.textContent = 'Use percentuais maiores que 0 e até 100, ou deixe em branco.'; return; }
          if (Object.keys(next).length && Math.abs(total - 100) > 0.01) { status.textContent = `Os percentuais somam ${String(roundMoney(total)).replace('.', ',')}%. A soma precisa ser 100%.`; return; }
          saveCategoryAllocation(category, Object.keys(next).length ? { to: ProfitCalc.SHARED, split: next } : { to: ProfitCalc.SHARED });
        });
        group.append(apply);
        splitCell.append(group);
      } else {
        splitCell.textContent = current === ProfitCalc.SHARED ? 'Pela receita do mês' : '—';
      }
    });
    if (focused) {
      const again = [...body.querySelectorAll('[aria-label]')].find(node => node.getAttribute('aria-label') === focused);
      if (again) again.focus();
    }
  }

  function renderProfitHistory(months, key) {
    const keys = Array.from({ length: 12 }, (_, index) => shiftMonthKey(key, index - 11));
    const items = keys.map(monthKey => months.get(monthKey) || emptyProfitMonth(monthKey));
    const container = document.getElementById('profitChart');
    const withData = items.filter(item => item.saleCount || item.expenseCount);
    if (!withData.length) {
      clearChart(container);
      showChartEmpty(container, 'Sem vendas nem despesas nos últimos 12 meses.');
    } else {
      const labels = items.map(item => profitMonthLabel(item.key, true));
      mountChart(container, {
        grid: { left: 12, right: 12, top: 36, bottom: 4, containLabel: true },
        legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 12, textStyle: { color: chartTheme.text, fontSize: 12 } },
        tooltip: chartTooltip(params => `${escapeChartText(params[0].axisValueLabel)}<br>${params.map(point => `${escapeChartText(point.seriesName)}: <b>${money.format(point.value)}</b>`).join('<br>')}`),
        xAxis: {
          type: 'category', data: labels, axisTick: { show: false },
          axisLine: { lineStyle: { color: chartTheme.axis } },
          axisLabel: { color: chartTheme.text, fontSize: 11, hideOverlap: true }
        },
        yAxis: {
          type: 'value', splitNumber: 4,
          axisLabel: { color: chartTheme.text, fontSize: 11, formatter: value => value < 0 ? `−${compactMoney(-value)}` : compactMoney(value) },
          splitLine: { lineStyle: { color: chartTheme.grid } }
        },
        series: [
          { name: 'Vendas', type: 'bar', data: items.map(item => item.sales), barMaxWidth: 22, itemStyle: { color: chartTheme.navy, borderRadius: [4, 4, 0, 0] } },
          { name: 'Despesas', type: 'bar', data: items.map(item => item.expenses), barMaxWidth: 22, itemStyle: { color: chartTheme.mist, borderRadius: [4, 4, 0, 0] } },
          { name: 'Lucro', type: 'line', data: items.map(item => item.profit), symbol: 'circle', symbolSize: 7, lineStyle: { color: '#17704a', width: 2.5 }, itemStyle: { color: '#17704a' } }
        ]
      }, `Vendas, despesas e lucro por mês: ${items.map(item => `${profitMonthLabel(item.key, true)} lucro ${money.format(item.profit)}`).join('; ')}`);
    }

    const body = document.getElementById('profitHistoryBody');
    body.replaceChildren();
    const rows = [...withData].reverse();
    if (!rows.length) {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = 7;
      cell.className = 'empty-row';
      cell.textContent = 'Sem vendas nem despesas nos últimos 12 meses.';
      return;
    }
    rows.forEach(item => {
      const row = body.insertRow();
      if (item.key === key) row.className = 'profit-row-selected';
      const cell = (text, className) => {
        const node = row.insertCell();
        node.textContent = text;
        if (className) node.className = className;
      };
      cell(profitMonthLabel(item.key));
      cell(money.format(item.sales), 'amount');
      cell(money.format(item.expenses), 'amount');
      cell(money.format(item.profit), `amount${item.profit < 0 ? ' profit-negative' : ''}`);
      const rowStatus = profitMarginStatus(item.margin);
      cell(item.margin === null ? '—' : `${rowStatus && rowStatus.below ? '▼ ' : ''}${percent.format(item.margin)}`,
        `amount${item.margin !== null && item.margin < 0 ? ' profit-negative' : ''}${rowStatus && rowStatus.below ? ' profit-below-target' : ''}`);
      if (rowStatus && rowStatus.below) row.cells[row.cells.length - 1].title = `Abaixo da meta de ${percent.format(marginTarget)}`;
      cell(money.format(item.variable), 'amount');
      cell(item.breakEvenSales === null ? '—' : item.breakEvenSales === Infinity ? 'Não fecha' : money.format(item.breakEvenSales), 'amount');
    });
  }

  function refreshProfitView() {
    if (!document.getElementById('profitPage').hidden) renderProfit();
  }

  // Gestão de pessoas › Pessoas: cadastro único (dados, contratos e acesso ao app).
  function showPersons() {
    if (!hasPermission('people')) {
      showAccessDenied('Gestão de pessoas');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('persons');
    setError('');
    showPersonList();
    loadPeople();
    document.getElementById('personsHeading').focus();
  }

  // Gestão de pessoas › Histórico de alterações: lê o audit_log (só leitura; quem grava é o banco e o servidor).
  const auditEls = {
    page: document.getElementById('auditPage'),
    heading: document.getElementById('auditHeading'),
    startDate: document.getElementById('auditStartDate'),
    form: document.getElementById('auditFilters'),
    person: document.getElementById('auditPerson'),
    type: document.getElementById('auditType'),
    actor: document.getElementById('auditActor'),
    from: document.getElementById('auditFrom'),
    to: document.getElementById('auditTo'),
    clear: document.getElementById('auditClear'),
    count: document.getElementById('auditCount'),
    status: document.getElementById('auditStatus'),
    list: document.getElementById('auditList'),
    more: document.getElementById('auditMore'),
    dialog: document.getElementById('auditDialog'),
    dialogHeading: document.getElementById('auditDialogHeading'),
    dialogSub: document.getElementById('auditDialogSub'),
    dialogStatus: document.getElementById('auditDialogStatus'),
    dialogList: document.getElementById('auditDialogList'),
    dialogMore: document.getElementById('auditDialogMore'),
    dialogClose: document.getElementById('auditDialogClose')
  };
  const auditPageSize = 50;
  const auditTypeLabels = {
    contract: 'Contrato',
    supplier_contract: 'Contrato de fornecedor',
    timesheet: 'Folha de ponto',
    person: 'Pessoa',
    payroll: 'Folha de pagamentos',
    app_access: 'Acesso ao app',
    user: 'Permissões de usuário',
    login: 'Entrada no app',
    panel_login: 'Entrada no painel',
    expense: 'Despesa',
    finance_setting: 'Configuração do financeiro',
    bill: 'Conta a pagar',
    bill_series: 'Conta recorrente',
    sale: 'Venda',
    product: 'Produto',
    sales_import: 'Planilha de vendas',
    closing: 'Conferência do dia',
    settlement: 'Baixa de venda',
    cashflow: 'Fluxo de caixa',
    sheet_queue: 'Fila da planilha',
    invoice: 'Nota fiscal emitida',
    receivable: 'Recebimento de nota',
    incoming: 'Nota fiscal recebida',
    audit: 'Histórico'
  };
  const auditFinanceTypes = ['sheet_queue', 'expense', 'finance_setting', 'bill', 'bill_series', 'sale', 'product', 'sales_import', 'closing', 'settlement', 'cashflow', 'invoice', 'receivable', 'incoming'];
  const auditMoneyFields = new Set(['amount', 'paid_amount', 'total', 'default_price', 'expected', 'delivered', 'value']);
  const auditFieldLabels = {
    status: 'Situação',
    natureLabel: 'Natureza',
    startDate: 'Início',
    endDate: 'Fim',
    amount: 'Valor',
    compensationType: 'Tipo de remuneração',
    paymentSchedule: 'Forma de pagamento',
    advancePercent: 'Percentual do adiantamento',
    workload: 'Jornada semanal',
    notes: 'Observações',
    personId: 'Pessoa',
    role: 'Cargo',
    department: 'Departamento',
    files: 'Documentos',
    termination: 'Encerramento',
    paymentFrequencyLabel: 'Frequência de pagamento',
    paymentFrequency: 'Frequência de pagamento',
    nature: 'Natureza',
    attachment: 'Anexo da folha',
    name: 'Nome',
    document: 'CPF/CNPJ',
    email: 'E-mail',
    phone: 'Telefone',
    birth_date: 'Data de nascimento',
    archived: 'Arquivada',
    active: 'Acesso ativo',
    pin: 'PIN',
    description: 'Descrição',
    category: 'Categoria',
    payee: 'Favorecido',
    date: 'Data',
    receipt: 'Comprovante',
    receiptFile: 'Arquivo do comprovante',
    title: 'Descrição',
    due_date: 'Vencimento',
    paid_at: 'Pago em',
    paid_on: 'Data do pagamento',
    paid_amount: 'Valor pago',
    series_id: 'Conta recorrente',
    occurrence: 'Ocorrência',
    kind: 'Tipo da conta',
    rule: 'Recorrência',
    starts_on: 'Início',
    ends_on: 'Fim',
    max_count: 'Máximo de ocorrências',
    sale_date: 'Data da venda',
    seller_name: 'Vendedor',
    address: 'Endereço',
    payment: 'Pagamento',
    payment_text: 'Pagamento (texto)',
    region: 'Região',
    total: 'Total',
    items: 'Itens',
    unit: 'Unidade',
    unit_plural: 'Unidade no plural',
    default_price: 'Preço sugerido',
    featured: 'Destaque',
    product_group: 'Grupo',
    method: 'Forma de recebimento',
    value: 'Valor',
    dueDate: 'Vencimento',
    paidAt: 'Pago em',
    customerName: 'Cliente',
    note: 'Observação',
    receivable_days: 'Prazo de recebimento (dias)',
    manifestation: 'Manifestação',
    launch: 'Lançamento',
    correction: 'Carta de correção',
    expenseCategories: 'Categorias de despesa',
    expenseOverrides: 'Ajustes de categoria',
    categoryAllocations: 'Destino dos custos',
    marginTarget: 'Meta de margem',
    billLinks: 'Contas ligadas a despesas',
    terminationFiles: 'Anexos do encerramento',
    'party.name': 'Nome do fornecedor',
    'party.document': 'CPF/CNPJ',
    'party.contact': 'Contato',
    'party.email': 'E-mail',
    'party.phone': 'Telefone',
    'party.service': 'Produto / serviço'
  };
  const auditContractStatus = { active: 'Ativo', scheduled: 'Programado', ended: 'Encerrado', suspended: 'Suspenso' };
  const auditState = { rows: [], filters: {}, exhausted: true, loading: false };
  const auditDialogState = { rows: [], filters: {}, exhausted: true, loading: false };

  function isAuditDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  }

  function formatAuditValue(row, value) {
    if (value === null || value === undefined || value === '') return row.field === 'endDate' ? 'Sem data final' : '—';
    const field = row.field || '';
    if (auditMoneyFields.has(field) && Number.isFinite(Number(value))) return money.format(Number(value));
    if (field === 'items' && Array.isArray(value)) {
      return value.length ? value.map(item => (Array.isArray(item) ? `${item[1]}× ${item[0]} (${money.format(Number(item[2]))})` : String(item))).join(', ') : 'Nenhum';
    }
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:/.test(value)) return auditTimeLabel(value);
    if (field === 'compensationType') return value === 'daily' ? 'Diária' : value === 'monthly' ? 'Mensal' : String(value);
    if (field === 'status' && (row.entity_type === 'contract' || row.entity_type === 'supplier_contract')) return auditContractStatus[value] || String(value);
    if (field === 'paymentSchedule') {
      const option = paymentScheduleOptions.find(item => item.value === value);
      return option ? option.label : String(value);
    }
    if (field === 'advancePercent') return `${value}%`;
    if (field === 'personId') {
      const person = peopleById.get(value);
      return person ? person.name : String(value);
    }
    if (row.entity_type === 'timesheet' && isAuditDate(field)) {
      return { present: 'Presente', absent: 'Ausente', leave: 'Afastamento / atestado', 'day-off': 'Folga / feriado' }[value] || String(value);
    }
    if (field.startsWith('permissions.')) return value === true ? 'com acesso' : 'sem acesso';
    if (field === 'active') return value === true ? 'Ativo' : 'Inativo';
    if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
    if (Array.isArray(value)) return value.length ? value.map(item => (item && item.name) || String(item)).join(', ') : 'Nenhum';
    if (field === 'termination' && typeof value === 'object') {
      return `Encerrado em ${formatContractDate(value.date)}${value.reason ? `. Justificativa: ${value.reason}` : ''}`;
    }
    if (typeof value === 'object') return value.name ? String(value.name) : JSON.stringify(value);
    if (isAuditDate(value)) return formatContractDate(value);
    return String(value);
  }

  function auditFieldLabel(row) {
    const field = row.field || '';
    if (row.entity_type === 'timesheet' && isAuditDate(field)) return `Ponto de ${formatContractDate(field).slice(0, 5)}`;
    if (field.startsWith('permissions.')) {
      const area = permissionAreas.find(item => item.key === field.slice('permissions.'.length));
      return `Permissão ${area ? area.label : field.slice('permissions.'.length)}`;
    }
    return auditFieldLabels[field] || field;
  }

  // Frase de uma linha do histórico, sem o nome da pessoa (ele vai à parte, quando a tela mostra vários itens).
  // Resumo de um item criado ou excluído do Financeiro: "Campo: valor, Campo: valor".
  function summarizeAuditObject(row, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
    const hidden = new Set(['id', 'created_at', 'updated_at', 'created_by', 'url', 'sale_id']);
    return Object.entries(value)
      .filter(([key, item]) => !hidden.has(key) && item !== null && item !== undefined && item !== '')
      .slice(0, 8)
      .map(([key, item]) => `${auditFieldLabels[key] || key}: ${formatAuditValue({ field: key, entity_type: row.entity_type }, item)}`)
      .join(', ');
  }

  function describeAccessRow(row) {
    const meta = row.meta || {};
    const where = meta.ip ? ` (IP ${meta.ip})` : '';
    if (row.action === 'login') return `Entrou no app${where}`;
    if (row.action === 'login_failed') return `Errou o PIN${meta.attempts_left !== undefined ? `, restam ${meta.attempts_left} tentativa(s)` : ''}${where}`;
    if (row.action === 'locked') return `Errou o PIN e o acesso foi bloqueado por ${meta.lock_minutes} minuto(s)${where}`;
    if (row.action === 'login_blocked') {
      return meta.reason === 'inativo'
        ? `Tentou entrar, mas o acesso está desativado ou a pessoa foi arquivada${where}`
        : `Tentou entrar durante o bloqueio (faltavam ${meta.lock_minutes} minuto(s))${where}`;
    }
    return row.action;
  }

  function describePanelAccessRow(row) {
    const meta = row.meta || {};
    const where = meta.ip ? ` (IP ${meta.ip})` : '';
    if (row.action === 'login') return `Entrou no painel${where}`;
    return meta.reason === 'sem_perfil'
      ? `Barrado: a conta não tem perfil no painel${where}`
      : `Barrado: a sessão não foi criada pelo login do Google${where}`;
  }

  function describeAuditRow(row) {
    const meta = row.meta || {};
    if (row.entity_type === 'audit' && row.entity_id === 'purge') return `Limpeza automática: ${meta.deleted} registro(s) com mais de 12 meses apagado(s)`;
    if (row.entity_type === 'audit') return 'Início do registro de alterações';
    if (row.entity_type === 'login') return describeAccessRow(row);
    if (row.entity_type === 'panel_login') return describePanelAccessRow(row);
    if (row.entity_type === 'sheet_queue') return 'Reenviou para a planilha um item da fila que tinha falhado';
    if (row.entity_type === 'payroll') {
      const total = meta.total !== undefined ? `, total ${money.format(Number(meta.total))}` : '';
      return `${row.after === 'fechada' ? 'Folha fechada' : 'Folha reaberta'}${total}`;
    }
    if (row.action === 'create') {
      if (row.entity_type === 'supplier_contract') {
        const after = row.after || {};
        const parts = [after.party && after.party.service, after.amount !== undefined && after.amount !== null ? money.format(Number(after.amount)) : ''].filter(Boolean);
        const files = (after.files || []).map(file => file && file.name).filter(Boolean);
        return `Contrato criado${parts.length ? ` (${parts.join(', ')})` : ''}${files.length ? `. Documentos: ${files.join(', ')}` : ''}`;
      }
      if (row.entity_type === 'contract') {
        const after = row.after || {};
        const parts = [after.role, after.amount !== undefined && after.amount !== null ? money.format(Number(after.amount)) : ''].filter(Boolean);
        return `Contrato criado${parts.length ? ` (${parts.join(', ')})` : ''}`;
      }
      if (row.entity_type === 'person') return 'Pessoa cadastrada';
      if (row.entity_type === 'app_access') return 'Acesso ao app liberado';
      if (row.entity_type === 'user') return 'Usuário criado';
      const created = auditFinanceTypes.includes(row.entity_type) ? summarizeAuditObject(row, row.after) : '';
      return `${auditTypeLabels[row.entity_type] || row.entity_type} criado${created ? ` (${created})` : ''}`;
    }
    if (row.action === 'delete') {
      if (row.entity_type === 'contract' || row.entity_type === 'supplier_contract') return 'Contrato excluído';
      if (row.entity_type === 'person') return 'Pessoa excluída';
      if (row.entity_type === 'user') return 'Usuário excluído';
      const removed = auditFinanceTypes.includes(row.entity_type) ? summarizeAuditObject(row, row.before) : '';
      return `${auditTypeLabels[row.entity_type] || row.entity_type} excluído${removed ? ` (${removed})` : ''}`;
    }
    if (row.field === 'pin') return 'PIN redefinido';
    return `${auditFieldLabel(row)}: ${formatAuditValue(row, row.before)} → ${formatAuditValue(row, row.after)}`;
  }

  function auditTimeLabel(value) {
    return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date(value));
  }

  // Linhas gravadas pelo mesmo salvamento (batch_id) viram um cartão só.
  function renderAuditRows(container, rows, { showEntity }) {
    container.replaceChildren();
    const groups = [];
    rows.forEach(row => {
      const last = groups[groups.length - 1];
      if (last && last.batch === row.batch_id) last.rows.push(row);
      else groups.push({ batch: row.batch_id, rows: [row] });
    });
    groups.forEach(group => {
      const first = group.rows[0];
      const card = document.createElement('article');
      card.className = 'audit-entry';
      const head = document.createElement('div');
      head.className = 'audit-entry-head';
      const time = document.createElement('time');
      time.dateTime = first.created_at;
      time.textContent = auditTimeLabel(first.created_at);
      const actor = document.createElement('span');
      actor.className = 'audit-entry-actor';
      actor.textContent = first.actor_email ? `por ${first.actor_email}` : first.entity_type === 'login' ? 'no app de vendas' : 'pelo sistema';
      head.append(time, actor);
      const lines = document.createElement('ul');
      lines.className = 'audit-entry-lines';
      // Dentro de um salvamento, na ordem em que foram registradas (o banco entrega da mais nova para a mais antiga).
      group.rows.slice().sort((a, b) => a.id - b.id).forEach(row => {
        const item = document.createElement('li');
        if (showEntity && row.entity_type !== 'audit') {
          const tag = document.createElement('span');
          tag.className = 'audit-tag';
          tag.textContent = auditTypeLabels[row.entity_type] || row.entity_type;
          item.append(tag, document.createTextNode(' '));
          if (row.label) {
            const who = document.createElement('strong');
            who.textContent = row.label;
            item.append(who, document.createTextNode(' — '));
          }
        }
        item.append(document.createTextNode(describeAuditRow(row)));
        lines.append(item);
      });
      card.append(head, lines);
      container.append(card);
    });
  }

  function escapeLike(value) {
    return value.replace(/[\\%_]/g, match => `\\${match}`);
  }

  async function fetchAuditRows(filters, offset) {
    let query = supabaseClient.from('audit_log').select('*');
    if (filters.entityType) query = query.eq('entity_type', filters.entityType);
    if (filters.entityId) query = query.eq('entity_id', filters.entityId);
    if (filters.personId) query = query.eq('person_id', filters.personId);
    if (filters.actor) query = query.ilike('actor_email', `%${escapeLike(filters.actor)}%`);
    if (filters.from) query = query.gte('created_at', `${filters.from}T00:00:00-03:00`);
    if (filters.to) query = query.lte('created_at', `${filters.to}T23:59:59.999-03:00`);
    const { data, error } = await query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + auditPageSize - 1);
    if (error) throw error;
    return data || [];
  }

  async function loadAuditInto(state, els, { reset, showEntity }) {
    if (state.loading) return;
    state.loading = true;
    els.status.textContent = 'Carregando…';
    els.status.classList.remove('is-error');
    els.status.setAttribute('role', 'status');
    els.more.disabled = true;
    try {
      const rows = await fetchAuditRows(state.filters, reset ? 0 : state.rows.length);
      state.rows = reset ? rows : state.rows.concat(rows);
      state.exhausted = rows.length < auditPageSize;
      renderAuditRows(els.list, state.rows, { showEntity });
      els.more.hidden = state.exhausted;
      els.status.textContent = state.rows.length ? '' : (els.emptyText || 'Nenhuma alteração registrada para esse filtro.');
    } catch (error) {
      console.error('Audit log load failed:', error);
      els.status.textContent = 'Não foi possível carregar o histórico agora. Tente de novo em instantes; se continuar, avise o suporte.';
      els.status.classList.add('is-error');
      els.status.setAttribute('role', 'alert');
      if (reset) {
        state.rows = [];
        els.list.replaceChildren();
        els.more.hidden = true;
      }
    } finally {
      state.loading = false;
      els.more.disabled = false;
    }
  }

  const auditPageView = { status: auditEls.status, list: auditEls.list, more: auditEls.more };
  const auditDialogView = { status: auditEls.dialogStatus, list: auditEls.dialogList, more: auditEls.dialogMore, emptyText: 'Nenhuma alteração registrada para este item.' };

  function readAuditFilters() {
    return {
      personId: auditEls.person.value,
      entityType: auditEls.type.value,
      actor: auditEls.actor.value.trim(),
      from: auditEls.from.value,
      to: auditEls.to.value
    };
  }

  async function loadAuditPage() {
    auditState.filters = readAuditFilters();
    if (auditState.filters.from && auditState.filters.to && auditState.filters.from > auditState.filters.to) {
      auditEls.status.textContent = 'A data inicial é depois da data final. Ajuste o período.';
      auditState.rows = [];
      auditEls.list.replaceChildren();
      auditEls.more.hidden = true;
      auditEls.count.textContent = '—';
      return;
    }
    await loadAuditInto(auditState, auditPageView, { reset: true, showEntity: true });
    auditEls.count.textContent = auditEls.status.classList.contains('is-error')
      ? '—'
      : `${auditState.rows.length}${auditState.exhausted ? '' : '+'} ${auditState.rows.length === 1 ? 'alteração' : 'alterações'}`;
    if (auditEls.startDate.textContent === 'data não disponível' || auditEls.startDate.textContent === '—') loadAuditStart();
  }

  function fillAuditFilterOptions() {
    const isAdmin = Boolean(currentUser && currentUser.isAdmin);
    const selectedPerson = auditEls.person.value;
    const selectedType = auditEls.type.value;
    auditEls.person.replaceChildren(new Option('Todas', ''));
    Array.from(peopleById.values())
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .forEach(person => auditEls.person.append(new Option(person.name, person.id)));
    auditEls.type.replaceChildren(new Option('Todos', ''));
    Object.entries(auditTypeLabels)
      .filter(([key]) => key !== 'audit' && isAdmin)
      .forEach(([key, label]) => auditEls.type.append(new Option(label, key)));
    auditEls.person.value = selectedPerson;
    auditEls.type.value = selectedType;
  }

  async function loadAuditStart() {
    try {
      const { data, error } = await supabaseClient.from('audit_log').select('created_at').eq('entity_type', 'audit').eq('entity_id', 'start').order('created_at', { ascending: true }).range(0, 0);
      if (error) throw error;
      auditEls.startDate.textContent = data && data.length
        ? new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' }).format(new Date(data[0].created_at))
        : 'data não disponível';
    } catch (error) {
      auditEls.startDate.textContent = 'data não disponível';
    }
  }

  function showAudit() {
    if (!currentUser || !currentUser.isAdmin) {
      showAccessDenied('Histórico de alterações');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('audit');
    setError('');
    fillAuditFilterOptions();
    loadAuditStart();
    loadAuditPage();
    auditEls.heading.focus();
  }

  // Histórico de um item (contrato ou folha de ponto do mês) em uma janela.
  async function openAuditDialog({ title, subtitle, entityType, entityId }) {
    if (!auditEls.dialog.showModal) return;
    auditEls.dialogHeading.textContent = title;
    auditEls.dialogSub.textContent = subtitle || '';
    auditDialogState.filters = { entityType, entityId };
    auditDialogState.rows = [];
    auditEls.dialogList.replaceChildren();
    auditEls.dialogMore.hidden = true;
    if (!auditEls.dialog.open) auditEls.dialog.showModal();
    await loadAuditInto(auditDialogState, auditDialogView, { reset: true, showEntity: false });
  }

  auditEls.form.addEventListener('submit', event => {
    event.preventDefault();
    loadAuditPage();
  });
  auditEls.clear.addEventListener('click', () => {
    auditEls.form.reset();
    loadAuditPage();
  });
  auditEls.more.addEventListener('click', async () => {
    await loadAuditInto(auditState, auditPageView, { reset: false, showEntity: true });
    auditEls.count.textContent = `${auditState.rows.length}${auditState.exhausted ? '' : '+'} alterações`;
  });
  auditEls.dialogMore.addEventListener('click', () => loadAuditInto(auditDialogState, auditDialogView, { reset: false, showEntity: false }));
  auditEls.dialogClose.addEventListener('click', () => auditEls.dialog.close());
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-audit-contract]');
    if (!button) return;
    const isSupplier = button.dataset.auditCategory === 'suppliers';
    const contract = contractRecords[button.dataset.auditCategory].find(item => item.id === button.dataset.auditContract);
    openAuditDialog({
      title: 'Histórico do contrato',
      subtitle: contract ? `${contract.party.name} · ${isSupplier ? contract.party.service : contract.party.role}` : '',
      entityType: isSupplier ? 'supplier_contract' : 'contract',
      entityId: button.dataset.auditContract
    });
  });
  document.getElementById('timesheetHistoryButton').addEventListener('click', () => {
    const contract = contractRecords.collaborators.find(item => item.id === elements.timesheetEmployee.value);
    const month = elements.timesheetMonth.value;
    if (!contract || !month) return;
    const [year, monthNumber] = month.split('-');
    openAuditDialog({
      title: 'Histórico da folha de ponto',
      subtitle: `${contract.party.name} · ${monthNumber}/${year}`,
      entityType: 'timesheet',
      entityId: `${contract.id}|${month}`
    });
  });
  elements.profileMenuAudit.addEventListener('click', () => {
    setProfileMenuOpen(false);
    showAudit();
  });

  // Minha conta › Fila da planilha (só administrador): as vendas do app com a situação do backup na planilha
  // (uma linha por venda, todas as datas, paginada) e as correções da conferência diária. Cada linha tem Corrigir,
  // Excluir e Reenviar. A leitura passa pelo servidor (api/sales-admin.js); a planilha nunca é alterada daqui:
  // as ações só mexem no banco ou põem a venda de novo na fila, e o worker envia.
  const sheetQueueEls = {
    heading: document.getElementById('sheetQueueHeading'),
    panelTitle: document.getElementById('sheetQueuePanelTitle'),
    summary: document.getElementById('sheetQueueSummary'),
    count: document.getElementById('sheetQueueCount'),
    tabs: document.getElementById('sheetQueueTabs'),
    form: document.getElementById('sheetQueueFilters'),
    searchField: document.getElementById('sheetQueueSearchField'),
    statusField: document.getElementById('sheetQueueStatusField'),
    search: document.getElementById('sheetQueueSearch'),
    status: document.getElementById('sheetQueueStatus'),
    from: document.getElementById('sheetQueueFrom'),
    to: document.getElementById('sheetQueueTo'),
    clear: document.getElementById('sheetQueueClear'),
    refresh: document.getElementById('sheetQueueRefresh'),
    statusText: document.getElementById('sheetQueueStatusText'),
    expenses: document.getElementById('sheetQueueExpenses'),
    expensesList: document.getElementById('sheetQueueExpensesList'),
    removals: document.getElementById('sheetQueueRemovals'),
    removalsList: document.getElementById('sheetQueueRemovalsList'),
    table: document.getElementById('sheetQueueTable'),
    head: document.getElementById('sheetQueueHead'),
    list: document.getElementById('sheetQueueList'),
    more: document.getElementById('sheetQueueMore')
  };
  const sheetQueueTabs = {
    queue: document.getElementById('sheetQueueTabQueue'),
    expenses: document.getElementById('sheetQueueTabExpenses'),
    log: document.getElementById('sheetQueueTabLog')
  };
  const sheetQueueRefreshMs = 30000;
  const sheetQueuePageSize = 50;
  const sheetQueueState = {
    tab: 'queue', items: [], hasMore: false, loading: false, request: 0, totals: null,
    // Filtros aplicados (o que "Filtrar" confirmou): Atualizar e a atualização automática usam estes, não o que está digitado.
    applied: { status: '', from: '', to: '', q: '' }
  };
  const sheetBackupLabels = { synced: 'No backup', pending: 'Na fila', error: 'Erro no backup', skipped: 'Não enviada' };
  const sheetLogLabels = {
    ausente: 'Venda ausente na planilha: reenviada',
    diferente: 'Venda diferente na planilha: reenviada',
    duplicada: 'Produto repetido na planilha: reenviada',
    sobrando: 'Linha sobrando na planilha: removida',
    abortado: 'Conferência interrompida por segurança (linhas demais desconhecidas)'
  };
  // Conferência das despesas: uma linha por tipo, com quantas despesas foram corrigidas.
  const sheetExpenseLogLabels = {
    despesas_ausente: count => `${number.format(count)} ${count === 1 ? 'despesa ausente' : 'despesas ausentes'} na planilha: reenviadas`,
    despesas_diferente: count => `${number.format(count)} ${count === 1 ? 'despesa diferente' : 'despesas diferentes'} na planilha: reenviadas`,
    despesas_sobrando: count => `${number.format(count)} ${count === 1 ? 'linha sobrando' : 'linhas sobrando'} na aba Despesas: ${count === 1 ? 'removida' : 'removidas'}`,
    despesas_abortado: count => `Conferência das despesas interrompida por segurança (${number.format(count)} linhas desconhecidas na aba)`
  };
  function sheetLogText(entry) {
    const format = sheetExpenseLogLabels[entry.kind];
    if (format) {
      const detail = entry.detail || {};
      return format(Number(detail.count ?? detail.orphans) || 0);
    }
    return sheetLogLabels[entry.kind] || entry.kind;
  }

  function stopSheetQueueRefresh() {
    if (sheetQueueRefreshTimer) window.clearInterval(sheetQueueRefreshTimer);
    sheetQueueRefreshTimer = null;
  }

  function startSheetQueueRefresh() {
    stopSheetQueueRefresh();
    sheetQueueRefreshTimer = window.setInterval(() => {
      // Não empilha pedidos, não roda com a aba escondida e não desfaz "Carregar mais" (só a primeira página se atualiza sozinha).
      if (document.visibilityState !== 'visible' || sheetQueueState.loading) return;
      if (sheetQueueState.items.length > sheetQueuePageSize) return;
      loadSheetQueue({ reset: true, auto: true });
    }, sheetQueueRefreshMs);
  }

  // kind: 'error' (vermelho, anunciado na hora), 'neutral' (cinza) ou 'ok' (verde).
  function setSheetQueueStatus(text, kind = 'ok') {
    const node = sheetQueueEls.statusText;
    node.textContent = text;
    node.classList.toggle('is-error', kind === 'error');
    node.classList.toggle('is-neutral', kind === 'neutral');
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  }

  function readSheetQueueFilters() {
    return { status: sheetQueueEls.status.value, from: sheetQueueEls.from.value, to: sheetQueueEls.to.value, q: sheetQueueEls.search.value.trim() };
  }

  function sheetQueueQuery(offset) {
    const { status, from, to, q } = sheetQueueState.applied;
    const view = { queue: 'sheetQueue', expenses: 'sheetExpenses', log: 'sheetLog' }[sheetQueueState.tab];
    const params = new URLSearchParams({ view, offset: String(offset) });
    if (sheetQueueState.tab !== 'log' && status) params.set('status', status);
    if (sheetQueueState.tab !== 'log' && q) params.set('q', q);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return `?${params.toString()}`;
  }

  function sheetTag(text, extraClass) {
    const tag = document.createElement('span');
    tag.className = `audit-tag ${extraClass || ''}`.trim();
    tag.textContent = text;
    return tag;
  }

  function sheetResendButton(id) {
    const button = document.createElement('button');
    button.className = 'button';
    button.type = 'button';
    button.textContent = 'Reenviar';
    button.dataset.sheetResend = String(id);
    return button;
  }

  // Colunas da tabela de cada aba.
  const sheetQueueColumns = {
    queue: ['Data e funcionário', 'Endereço', 'Produtos', 'Total', 'Backup', 'Ações'],
    expenses: ['Data', 'Descrição', 'Categoria', 'Pagamento', 'Valor', 'Origem', 'Situação'],
    log: ['Data', 'Correção']
  };

  function sheetBadge(text, tone) {
    const badge = document.createElement('span');
    badge.className = `contract-status ${tone}`.trim();
    badge.textContent = text;
    return badge;
  }

  // Uma venda numa linha: data, quem vendeu, endereço, produtos, total, pagamento, situação do backup e as ações.
  function renderSheetSale(sale) {
    const row = document.createElement('tr');
    const stacked = (main, below, className) => {
      const cell = salesCell(row, main, className);
      const small = document.createElement('small');
      small.textContent = below;
      cell.append(small);
    };
    stacked(formatIsoDate(sale.saleDate), sale.sellerName);
    const address = salesCell(row, sale.address, 'sales-address');
    if (sale.source === 'import') address.append(' ', sheetTag('Importada'));
    const productsCell = document.createElement('td');
    const productsList = document.createElement('div');
    productsList.className = 'sales-products';
    (sale.items.length ? sale.items : [null]).forEach(item => {
      const line = document.createElement('span');
      line.textContent = item ? `${number.format(item.qty)} × ${item.name}` : 'Sem detalhe';
      // O preço unitário fica na dica do mouse, para a linha não engrossar.
      if (item) line.title = `${money.format(item.unitPrice)} cada`;
      productsList.append(line);
    });
    productsCell.append(productsList);
    row.append(productsCell);
    stacked(money.format(sale.total), salePaymentText(sale.payment), 'sales-number');

    const status = sale.sheetStatus;
    const backup = document.createElement('td');
    backup.className = 'sheet-queue-backup';
    backup.append(sheetBadge(sheetBackupLabels[status] || status, status === 'synced' ? '' : status === 'error' ? 'ended' : 'suspended'));
    const queue = sale.queue;
    if (queue) {
      const parts = [`${queue.attempts} ${queue.attempts === 1 ? 'tentativa' : 'tentativas'}`];
      if (queue.status === 'pending' && queue.nextTryAt) parts.push(`próxima tentativa ${auditTimeLabel(queue.nextTryAt)}`);
      const attempts = document.createElement('small');
      attempts.textContent = parts.join(' · ');
      backup.append(attempts);
    }
    const errorText = (queue && queue.lastError) || sale.sheetError;
    if (errorText && status !== 'synced') {
      const error = document.createElement('small');
      error.className = 'sheet-queue-error';
      error.textContent = errorText;
      error.title = errorText;
      backup.append(error);
    }
    row.append(backup);

    const actionsCell = document.createElement('td');
    actionsCell.className = 'sales-actions';
    const actions = document.createElement('div');
    actions.className = 'sales-actions-group';
    if (status === 'pending' || status === 'error') actions.append(salesActionButton('Reenviar', 'resync', sale.id));
    if (sale.canEdit) actions.append(salesActionButton('Corrigir', 'edit', sale.id), salesActionButton('Excluir', 'delete', sale.id, true));
    actionsCell.append(actions);
    row.append(actionsCell);
    return row;
  }

  // Uma despesa numa linha, com a situação na planilha.
  function renderSheetExpense(expense) {
    const row = document.createElement('tr');
    salesCell(row, formatIsoDate(expense.date));
    salesCell(row, expense.description || 'Sem descrição', 'sales-address');
    salesCell(row, expense.category);
    salesCell(row, expense.payment || '—');
    salesCell(row, money.format(expense.amount), 'sales-number');
    salesCell(row, expense.origin);
    const [label, tone] = { synced: ['Na planilha', ''], pending: ['Na fila', 'suspended'], error: ['Erro no backup', 'ended'] }[expense.status] || [expense.status, 'suspended'];
    const status = document.createElement('td');
    status.append(sheetBadge(label, tone));
    row.append(status);
    return row;
  }

  // Uma correção da conferência diária.
  function renderSheetLog(entry) {
    const row = document.createElement('tr');
    salesCell(row, auditTimeLabel(entry.createdAt));
    salesCell(row, entry.label ? `${entry.label} — ${sheetLogText(entry)}` : sheetLogText(entry), 'sales-address');
    return row;
  }

  function renderSheetQueueItems() {
    const tab = sheetQueueState.tab;
    const head = document.createElement('tr');
    sheetQueueColumns[tab].forEach(name => {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = name;
      head.append(cell);
    });
    sheetQueueEls.head.replaceChildren(head);
    const render = { queue: renderSheetSale, expenses: renderSheetExpense, log: renderSheetLog }[tab];
    sheetQueueEls.list.replaceChildren(...sheetQueueState.items.map(render));
    sheetQueueEls.table.hidden = !sheetQueueState.items.length;
  }

  const sheetExpenseStatusLabels = { never: 'Ainda não enviadas', pending: 'Na fila', processing: 'Enviando', sent: 'Enviadas', dead: 'Falhou' };

  // Despesas na planilha: situação do último envio, o que ele mudou (incluídas, alteradas, removidas) e Reenviar se falhou.
  function renderSheetExpenses(expenses) {
    const section = sheetQueueEls.expenses;
    // O bloco é recriado a cada leitura: se o foco estava no Reenviar, ele volta para o botão novo (ou para o título).
    const hadFocus = sheetQueueEls.expensesList.contains(document.activeElement);
    if (!expenses || expenses.available === false) {
      section.hidden = true;
      sheetQueueEls.expensesList.replaceChildren();
      return;
    }
    section.hidden = false;
    section.classList.toggle('is-failed', Boolean(expenses.failed));
    const card = document.createElement('article');
    card.className = 'audit-entry';
    const head = document.createElement('div');
    head.className = 'audit-entry-head';
    const when = document.createElement('span');
    when.textContent = expenses.sentAt ? `Último envio: ${auditTimeLabel(expenses.sentAt)}` : 'Nenhum envio concluído ainda';
    head.append(when);
    if (expenses.attempts && (expenses.status === 'dead' || expenses.status === 'pending')) {
      const attempts = document.createElement('span');
      attempts.textContent = `${expenses.attempts} ${expenses.attempts === 1 ? 'tentativa' : 'tentativas'}`;
      head.append(attempts);
    }
    const lines = document.createElement('ul');
    lines.className = 'audit-entry-lines';
    const line = document.createElement('li');
    const tone = expenses.status === 'dead' ? 'is-dead' : expenses.status === 'sent' ? 'is-ok' : '';
    line.append(sheetTag(sheetExpenseStatusLabels[expenses.status] || expenses.status, tone));
    const summary = expenses.summary;
    if (summary) {
      const part = (value, one, many) => `${number.format(value)} ${value === 1 ? one : many}`;
      line.append(document.createTextNode(` ${part(summary.total, 'despesa', 'despesas')} na planilha · ${part(summary.added, 'incluída', 'incluídas')} · ${part(summary.updated, 'alterada', 'alteradas')} · ${part(summary.removed, 'removida', 'removidas')} no último envio`));
    } else {
      line.append(document.createTextNode(' Sem resumo de envio ainda.'));
    }
    lines.append(line);
    if (summary && summary.skipped) {
      const guard = document.createElement('li');
      guard.append(sheetTag('Atenção', 'is-dead'), document.createTextNode(` ${number.format(summary.skipped)} ${summary.skipped === 1 ? 'linha' : 'linhas'} da aba Despesas não ${summary.skipped === 1 ? 'é conhecida' : 'são conhecidas'} e ${summary.skipped === 1 ? 'não foi removida' : 'não foram removidas'} por segurança. Confira se a planilha é a certa.`));
      lines.append(guard);
    }
    card.append(head, lines);
    if (expenses.status === 'pending' && expenses.nextTryAt) {
      const next = document.createElement('p');
      next.className = 'panel-subtitle';
      next.textContent = `Próximo envio: ${auditTimeLabel(expenses.nextTryAt)}`;
      card.append(next);
    }
    if (expenses.lastError && expenses.status !== 'sent') {
      const error = document.createElement('p');
      error.className = 'sheet-queue-error';
      error.textContent = expenses.lastError;
      card.append(error);
    }
    if (expenses.canResend && expenses.itemId) {
      const actions = document.createElement('div');
      actions.className = 'sheet-queue-actions';
      const button = sheetResendButton(expenses.itemId);
      button.dataset.sheetResendKind = 'expenses';
      actions.append(button);
      card.append(actions);
    }
    sheetQueueEls.expensesList.replaceChildren(card);
    if (hadFocus) {
      const heading = document.getElementById('sheetQueueExpensesHeading');
      const again = card.querySelector('[data-sheet-resend]');
      if (again) again.focus();
      else {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
  }

  // Remoções da planilha que falharam (venda já excluída, linha ainda lá): só Reenviar.
  function renderSheetRemovals(removals, total) {
    sheetQueueEls.removals.hidden = !removals.length;
    document.getElementById('sheetQueueRemovalsHeading').textContent = total > removals.length
      ? `Remoções que falharam (mostrando ${number.format(removals.length)} de ${number.format(total)})`
      : 'Remoções que falharam';
    sheetQueueEls.removalsList.replaceChildren(...removals.map(item => {
      const card = document.createElement('article');
      card.className = 'audit-entry';
      const head = document.createElement('div');
      head.className = 'audit-entry-head';
      const time = document.createElement('time');
      time.dateTime = item.createdAt;
      time.textContent = auditTimeLabel(item.createdAt);
      const attempts = document.createElement('span');
      attempts.textContent = `${item.attempts} ${item.attempts === 1 ? 'tentativa' : 'tentativas'}`;
      head.append(time, attempts);
      const lines = document.createElement('ul');
      lines.className = 'audit-entry-lines';
      const line = document.createElement('li');
      const what = document.createElement('strong');
      what.textContent = item.label;
      line.append(sheetTag('Falhou', 'is-dead'), document.createTextNode(' '), what, document.createTextNode(' — remover da planilha'));
      lines.append(line);
      card.append(head, lines);
      if (item.lastError) {
        const error = document.createElement('p');
        error.className = 'sheet-queue-error';
        error.textContent = item.lastError;
        card.append(error);
      }
      const actions = document.createElement('div');
      actions.className = 'sheet-queue-actions';
      actions.append(sheetResendButton(item.id));
      card.append(actions);
      return card;
    }));
  }

  function renderSheetQueueHeader() {
    const isLog = sheetQueueState.tab === 'log';
    const isExpenses = sheetQueueState.tab === 'expenses';
    sheetQueueEls.searchField.hidden = isLog;
    sheetQueueEls.statusField.hidden = isLog;
    sheetQueueEls.panelTitle.textContent = isLog ? 'Correções da conferência diária' : isExpenses ? 'Despesas' : 'Vendas';
    sheetQueueEls.search.placeholder = isExpenses ? 'Descrição, categoria ou favorecido' : 'Endereço ou funcionário';
    // Despesa não tem "Não enviada", e "No backup" aqui se chama "Na planilha".
    for (const option of sheetQueueEls.status.options) {
      if (option.value === 'skipped') option.hidden = option.disabled = isExpenses;
      if (option.value === 'synced') option.textContent = isExpenses ? 'Na planilha' : 'No backup';
    }
    const totals = sheetQueueState.totals;
    sheetQueueEls.summary.textContent = isLog
      ? 'Uma vez por dia o sistema compara a planilha com o banco e corrige as diferenças.'
      : totals
        ? `${number.format(totals.pending)} na fila agora · ${number.format(totals.dead)} ${totals.dead === 1 ? 'falhou' : 'falharam'}. Filtre por situação, período e busca.`
        : 'Filtre por situação, período e busca.';
    const noun = isLog ? ['correção', 'correções'] : isExpenses ? ['despesa', 'despesas'] : ['venda', 'vendas'];
    const total = sheetQueueState.items.length;
    sheetQueueEls.count.textContent = `${total}${sheetQueueState.hasMore ? '+' : ''} ${total === 1 ? noun[0] : noun[1]}`;
  }

  function clearSheetQueueList() {
    sheetQueueState.items = [];
    sheetQueueState.hasMore = false;
    sheetQueueEls.list.replaceChildren();
    sheetQueueEls.table.hidden = true;
    sheetQueueEls.expenses.hidden = true;
    sheetQueueEls.expensesList.replaceChildren();
    sheetQueueEls.removals.hidden = true;
    sheetQueueEls.removalsList.replaceChildren();
    sheetQueueEls.more.hidden = true;
    sheetQueueEls.count.textContent = '—';
  }

  // reset: recomeça da primeira página.
  // auto: atualização automática (sem "Carregando…", não roda se outra carga está em andamento e não apaga a lista se falhar).
  // silent: recarga depois de uma ação (sem "Carregando…" nem apagar a lista; as mensagens da ação continuam na tela).
  async function loadSheetQueue({ reset, auto = false, silent = false } = {}) {
    if (auto && sheetQueueState.loading) return;
    const quiet = auto || silent;
    // Uma carga nova invalida a que ainda estiver em andamento (troca de aba, outro filtro): a resposta velha é descartada.
    const request = ++sheetQueueState.request;
    sheetQueueState.loading = true;
    if (!quiet) {
      setSheetQueueStatus('Carregando…');
      // A mensagem de uma ação anterior (reenviar, corrigir, excluir) não vale para o filtro novo.
      salesApp.status.textContent = '';
    }
    sheetQueueEls.more.disabled = true;
    try {
      const offset = reset ? 0 : sheetQueueState.items.length;
      const result = await salesAdminRequest('GET', sheetQueueQuery(offset));
      if (request !== sheetQueueState.request) return;
      const items = Array.isArray(result.items) ? result.items : [];
      sheetQueueState.items = reset ? items : sheetQueueState.items.concat(items);
      sheetQueueState.hasMore = Boolean(result.hasMore);
      if (sheetQueueState.tab !== 'log') {
        sheetQueueState.totals = { pending: Number(result.pending) || 0, dead: Number(result.dead) || 0 };
        if (reset) {
          renderSheetExpenses(sheetQueueState.tab === 'expenses' ? result.expenses : null);
          renderSheetRemovals(Array.isArray(result.removals) ? result.removals : [], Number(result.removalsTotal) || 0);
        }
      }
      sheetQueueEls.more.hidden = !sheetQueueState.hasMore;
      renderSheetQueueItems();
      renderSheetQueueHeader();
      // Depois de uma ação a mensagem dela continua na tela; só a lista vazia ganha o aviso.
      if (silent && sheetQueueState.items.length) return;
      if (sheetQueueState.items.length) setSheetQueueStatus('');
      else setSheetQueueStatus({ log: 'Nenhuma correção da conferência nesse período.', expenses: 'Nenhuma despesa para esse filtro.', queue: 'Nenhuma venda para esse filtro.' }[sheetQueueState.tab], 'neutral');
    } catch (error) {
      console.error('Sheet queue load failed:', error);
      if (request !== sheetQueueState.request) return;
      // Na recarga pedida pela pessoa a lista velha sai (não finge estar atualizada); na automática ela fica, com o aviso.
      if (!quiet) {
        clearSheetQueueList();
        sheetQueueState.totals = null;
        renderSheetQueueHeader();
        sheetQueueEls.count.textContent = '—';
      }
      setSheetQueueStatus(error && error.message ? error.message : 'Não foi possível carregar a fila agora. Tente de novo em instantes.', 'error');
    } finally {
      if (request === sheetQueueState.request) sheetQueueState.loading = false;
      sheetQueueEls.more.disabled = false;
    }
  }

  function setSheetQueueTab(tab, { focus = false } = {}) {
    sheetQueueState.tab = tab;
    sheetQueueState.request += 1;
    sheetQueueState.loading = false;
    if (tab === 'expenses' && sheetQueueEls.status.value === 'skipped') sheetQueueEls.status.value = '';
    sheetQueueState.applied = readSheetQueueFilters();
    Object.entries(sheetQueueTabs).forEach(([key, button]) => {
      const active = key === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    if (focus) sheetQueueTabs[tab].focus();
    document.getElementById('sheetQueuePanel').setAttribute('aria-labelledby', sheetQueueTabs[tab].id);
    closeSaleEditor();
    clearSheetQueueList();
    setSheetQueueStatus('');
    renderSheetQueueHeader();
    loadSheetQueue({ reset: true });
  }

  function showSheetQueue(tab = 'queue') {
    if (!currentUser || !currentUser.isAdmin) {
      showAccessDenied('Fila da planilha');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('sheetQueue');
    setError('');
    setSheetQueueTab(tab);
    startSheetQueueRefresh();
    sheetQueueEls.heading.focus();
  }

  elements.profileMenuSheetQueue.addEventListener('click', () => {
    setProfileMenuOpen(false);
    showSheetQueue();
  });
  Object.entries(sheetQueueTabs).forEach(([key, button]) => {
    button.addEventListener('click', () => { if (sheetQueueState.tab !== key) setSheetQueueTab(key); });
  });
  // Setas, Home e End movem entre as abas (só a aba ativa entra na ordem do Tab).
  sheetQueueEls.tabs.addEventListener('keydown', event => {
    const keys = Object.keys(sheetQueueTabs);
    const index = keys.indexOf(sheetQueueState.tab);
    const next = { ArrowRight: (index + 1) % keys.length, ArrowLeft: (index - 1 + keys.length) % keys.length, Home: 0, End: keys.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setSheetQueueTab(keys[next], { focus: true });
  });
  sheetQueueEls.form.addEventListener('submit', event => {
    event.preventDefault();
    const filters = readSheetQueueFilters();
    if (filters.from && filters.to && filters.from > filters.to) {
      setSheetQueueStatus('A data inicial é depois da data final. Ajuste o período.', 'neutral');
      return;
    }
    sheetQueueState.applied = filters;
    loadSheetQueue({ reset: true });
  });
  sheetQueueEls.clear.addEventListener('click', () => {
    sheetQueueEls.form.reset();
    sheetQueueState.applied = readSheetQueueFilters();
    loadSheetQueue({ reset: true });
  });
  sheetQueueEls.refresh.addEventListener('click', () => loadSheetQueue({ reset: true }));
  sheetQueueEls.more.addEventListener('click', () => loadSheetQueue({ reset: false }));

  // Ações da venda (Corrigir, Excluir, Reenviar) na linha da lista.
  sheetQueueEls.list.addEventListener('click', event => {
    const button = event.target.closest('[data-sale-action]');
    if (!button) return;
    const sale = sheetQueueState.items.find(entry => entry.id === button.dataset.saleId);
    if (sale) runSaleAction(button.dataset.saleAction, sale, button);
  });

  // Reenviar um item que falhou: uma remoção da planilha ou o envio das despesas.
  async function resendSheetItem(event) {
    const button = event.target.closest('[data-sheet-resend]');
    if (!button || button.disabled) return;
    const isExpenses = button.dataset.sheetResendKind === 'expenses';
    button.disabled = true;
    try {
      const result = await salesAdminRequest('POST', '', { action: 'resendQueueItem', id: Number(button.dataset.sheetResend) });
      // Recarrega primeiro (uma recarga pedida invalida a automática em andamento): ela limpa a mensagem de status.
      await loadSheetQueue({ reset: true });
      setSheetQueueStatus(result && result.discarded
        ? 'A venda foi excluída depois da falha, então o item foi descartado.'
        : isExpenses
          ? 'Despesas reenviadas: a aba Despesas é atualizada em até 1–2 minutos.'
          : 'Remoção reenviada: ela entra na fila e a linha sai da planilha em até 1–2 minutos.');
    } catch (error) {
      button.disabled = false;
      setSheetQueueStatus(error && error.message ? error.message : 'Não foi possível reenviar agora.', 'error');
    }
  }
  sheetQueueEls.removalsList.addEventListener('click', resendSheetItem);
  sheetQueueEls.expensesList.addEventListener('click', resendSheetItem);

  // Gestão de pessoas › Acessos ao app: funcionários do app de vendas (somente administrador).
  function showAppAccess() {
    if (!currentUser || !currentUser.isAdmin) {
      showAccessDenied('Acessos ao app');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('appAccess');
    setError('');
    loadSalesEmployees();
    document.getElementById('appAccessHeading').focus();
  }

  async function showProfit() {
    if (!hasPermission('finance')) {
      showAccessDenied('Financeiro');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('profit');
    setError('');
    document.getElementById('profitMonth').value = '';
    profitState.loading = true;
    renderProfit();
    document.getElementById('profitHeading').focus();
    // Sempre relê as vendas do banco: elas trazem os valores e os itens (produto e quantidade) do mês.
    try {
      await loadAppSheet();
    } finally {
      profitState.loading = false;
      refreshProfitView();
    }
  }


  // ---------- Fluxo de caixa ----------
  // O servidor (api/sales-admin.js?view=cashflow) junta notas, vendas á receber, contas a pagar, recorrentes previstas e
  // parcelas de notas de entrada e devolve 90 dias. Aqui só se escolhe o período (30, 60 ou 90) e se mostra.
  const cashflowState = { data: null, loading: false, error: '', range: 30, open: new Set() };
  const cashflowEl = {
    range: document.getElementById('cashflowRange'),
    error: document.getElementById('cashflowError'),
    alertBox: document.getElementById('cashflowAlertBox'),
    status: document.getElementById('cashflowStatus'),
    balanceAmount: document.getElementById('cashflowBalanceAmount'),
    balanceDate: document.getElementById('cashflowBalanceDate'),
    balanceInfo: document.getElementById('cashflowBalanceInfo'),
    settingsForm: document.getElementById('cashflowSettingsForm'),
    receivableDays: document.getElementById('cashflowReceivableDays'),
    settingsSave: document.getElementById('cashflowSettingsSave'),
    inValue: document.getElementById('cashflowIn'),
    inSub: document.getElementById('cashflowInSub'),
    outValue: document.getElementById('cashflowOut'),
    outSub: document.getElementById('cashflowOutSub'),
    endValue: document.getElementById('cashflowEnd'),
    endSub: document.getElementById('cashflowEndSub'),
    missing: document.getElementById('cashflowMissing'),
    tableSub: document.getElementById('cashflowTableSub'),
    body: document.getElementById('cashflowBody'),
    homeAlert: document.getElementById('homeCashflowAlert'),
    bellAlert: document.getElementById('billsCashflowAlert')
  };
  const CASHFLOW_ORIGINS = { invoice: 'Nota fiscal', sale: 'Venda á receber', bill: 'Conta a pagar', forecast: 'Conta recorrente prevista', parcel: 'Parcela de nota de entrada' };

  // Valor obrigatório (vazio = inválido). Não confundir com parseMoneyInput, que aceita campo em branco.
  function parseRequiredMoney(text) {
    const clean = String(text || '').trim().replace(/R\$\s*/i, '').replace(/\s/g, '');
    if (!clean) return NaN;
    const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean;
    return /^-?\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
  }

  const cashflowDateLabel = iso => {
    const date = parseIsoDate(iso);
    return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
  };
  const cashflowWeekday = iso => ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][parseIsoDate(iso).getDay()];

  function cashflowAlertText(data) {
    if (!data) return null;
    if (!data.balance) return null;
    if (data.stale) return { stale: true, text: `O saldo foi informado há ${plural(data.balance.ageDays, 'dia', 'dias')}. Atualize o saldo para o alerta de caixa valer.` };
    if (data.alert) return { stale: false, text: `Caixa negativo previsto em ${cashflowDateLabel(data.alert.date)}: faltam ${money.format(data.alert.shortfall)}.` };
    return null;
  }

  // Alerta no Início e no sino (só para quem tem acesso ao Financeiro).
  function renderCashflowAlerts() {
    const info = hasPermission('finance') ? cashflowAlertText(cashflowState.data) : null;
    [cashflowEl.homeAlert, cashflowEl.bellAlert].forEach(node => {
      node.hidden = !info;
      node.classList.toggle('is-stale', Boolean(info && info.stale));
      if (info) node.textContent = info.text;
    });
    // O selo do sino soma o alerta de caixa às contas que pedem atenção.
    const attention = (billsLoadError ? 0 : bills.filter(needsAttention).length) + (info && !info.stale ? 1 : 0);
    billElements.badge.hidden = attention === 0;
    billElements.badge.textContent = String(attention);
    billElements.bell.setAttribute('aria-label', attention
      ? `Avisos de contas, ${attention} ${attention === 1 ? 'precisa' : 'precisam'} de atenção`
      : 'Avisos de contas');
  }

  function setCashflowStatus(message, success = true) {
    cashflowEl.status.textContent = message;
    cashflowEl.status.classList.toggle('is-error', !success);
  }

  function cashflowSlice() {
    const data = cashflowState.data;
    return data.days.slice(0, cashflowState.range);
  }

  function cashflowCell(text, className) {
    const cell = document.createElement('td');
    if (className) cell.className = className;
    cell.textContent = text;
    return cell;
  }

  function cashflowRows(days) {
    // 30 dias: um dia por linha. 60 e 90 dias: uma semana por linha (o alerta é calculado por dia no servidor).
    if (cashflowState.range <= 30) return days.map(day => ({ key: day.date, label: `${cashflowWeekday(day.date)} ${cashflowDateLabel(day.date)}`, days: [day] }));
    const rows = [];
    for (let index = 0; index < days.length; index += 7) {
      const chunk = days.slice(index, index + 7);
      rows.push({ key: chunk[0].date, label: `${cashflowDateLabel(chunk[0].date)} a ${cashflowDateLabel(chunk[chunk.length - 1].date)}`, days: chunk });
    }
    return rows;
  }

  // Detalhe de um dia (ou semana): entradas e saídas em blocos separados, com subtotal, origem e situação de cada lançamento.
  function cashflowDetail(items, showDate) {
    const wrap = document.createElement('div');
    wrap.className = 'cashflow-detail';
    [['in', 'Entradas'], ['out', 'Saídas']].forEach(([direction, title]) => {
      const group = items.filter(item => item.direction === direction);
      if (!group.length) return;
      const section = document.createElement('section');
      section.className = `cashflow-group ${direction}`;
      const head = document.createElement('header');
      const name = document.createElement('h4');
      name.textContent = `${title} · ${plural(group.length, 'lançamento', 'lançamentos')}`;
      const total = document.createElement('strong');
      total.textContent = money.format(group.reduce((sum, item) => sum + item.amount, 0));
      head.append(name, total);
      const list = document.createElement('ul');
      group.forEach(item => {
        const li = document.createElement('li');
        const text = document.createElement('span');
        text.className = 'cashflow-item-text';
        const label = document.createElement('span');
        label.className = 'cashflow-item-label';
        label.textContent = item.label;
        const meta = document.createElement('span');
        meta.className = 'cashflow-item-meta';
        const origin = document.createElement('span');
        origin.className = `cashflow-chip origin-${item.source}`;
        origin.textContent = CASHFLOW_ORIGINS[item.source] || item.source;
        meta.append(origin);
        if (item.late) {
          const late = document.createElement('span');
          late.className = 'cashflow-chip is-late';
          late.textContent = `Atrasado · venceu em ${cashflowDateLabel(item.dueDate)}`;
          meta.append(late);
        }
        if (showDate) {
          const day = document.createElement('span');
          day.className = 'cashflow-item-day';
          day.textContent = `${direction === 'in' ? 'Entra' : 'Sai'} no dia ${cashflowDateLabel(item.date)}`;
          meta.append(day);
        }
        text.append(label, meta);
        const amount = document.createElement('strong');
        amount.className = 'cashflow-item-amount';
        amount.textContent = money.format(item.amount);
        li.append(text, amount);
        list.append(li);
      });
      section.append(head, list);
      wrap.append(section);
    });
    return wrap;
  }

  function renderCashflowRows(data) {
    const alertDate = data.projectedNegative ? data.projectedNegative.date : '';
    const rows = cashflowRows(cashflowSlice());
    const nodes = [];
    rows.forEach(row => {
      const inflow = row.days.reduce((sum, day) => sum + day.inflow, 0);
      const outflow = row.days.reduce((sum, day) => sum + day.outflow, 0);
      const last = row.days[row.days.length - 1];
      const items = row.days.flatMap(day => day.items.map(item => ({ ...item, date: day.date })));
      const hasAlert = Boolean(alertDate) && row.days.some(day => day.date === alertDate);
      const open = cashflowState.open.has(row.key);
      const tr = document.createElement('tr');
      tr.className = `cashflow-day-row${hasAlert ? ' has-alert' : ''}${items.length ? '' : ' is-quiet'}`;
      const first = document.createElement('td');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'cashflow-toggle';
      toggle.disabled = !items.length;
      toggle.setAttribute('aria-expanded', String(open && items.length > 0));
      toggle.dataset.cashflowKey = row.key;
      toggle.textContent = `${items.length ? (open ? '▾' : '▸') : '·'} ${row.label}`;
      first.append(toggle);
      tr.append(first, cashflowCell(inflow ? money.format(inflow) : '—', 'amount'),
        cashflowCell(outflow ? money.format(outflow) : '—', 'amount'),
        cashflowCell(last.balance === null ? '—' : money.format(last.balance), `amount${last.balance !== null && last.balance < 0 ? ' is-negative' : ''}`));
      nodes.push(tr);
      if (open && items.length) {
        const detail = document.createElement('tr');
        detail.className = 'cashflow-detail-row';
        const cell = document.createElement('td');
        cell.colSpan = 4;
        cell.append(cashflowDetail(items, row.days.length > 1));
        detail.append(cell);
        nodes.push(detail);
      }
    });
    cashflowEl.body.replaceChildren(...nodes);
  }

  function renderCashflow() {
    renderCashflowAlerts();
    const data = cashflowState.data;
    cashflowEl.error.hidden = !cashflowState.error;
    cashflowEl.error.textContent = cashflowState.error;
    if (!data) {
      cashflowEl.alertBox.hidden = true;
      cashflowEl.body.replaceChildren();
      const row = document.createElement('tr');
      const cell = cashflowCell(cashflowState.loading ? 'Carregando…' : 'Sem dados.', 'empty-row');
      cell.colSpan = 4;
      row.append(cell);
      cashflowEl.body.append(row);
      [cashflowEl.inValue, cashflowEl.outValue, cashflowEl.endValue].forEach(node => { node.textContent = '—'; });
      return;
    }
    const days = cashflowSlice();
    const totalIn = days.reduce((sum, day) => sum + day.inflow, 0);
    const totalOut = days.reduce((sum, day) => sum + day.outflow, 0);
    const lastDay = days[days.length - 1];
    const range = cashflowState.range;
    cashflowEl.inValue.textContent = money.format(totalIn);
    cashflowEl.inSub.textContent = `Próximos ${range} dias`;
    cashflowEl.outValue.textContent = money.format(totalOut);
    cashflowEl.outSub.textContent = `Próximos ${range} dias`;
    cashflowEl.endValue.textContent = lastDay.balance === null ? '—' : money.format(lastDay.balance);
    cashflowEl.endValue.classList.toggle('is-negative', lastDay.balance !== null && lastDay.balance < 0);
    cashflowEl.endSub.textContent = lastDay.balance === null ? 'Informe o saldo de hoje' : `Em ${cashflowDateLabel(lastDay.date)}`;

    const info = cashflowAlertText(data);
    cashflowEl.alertBox.hidden = !info;
    cashflowEl.alertBox.classList.toggle('is-stale', Boolean(info && info.stale));
    if (info) {
      cashflowEl.alertBox.textContent = info.text;
    }
    if (data.stale && data.projectedNegative) {
      cashflowEl.alertBox.hidden = false;
      cashflowEl.alertBox.textContent = `${info.text} Pela projeção com o saldo antigo, o caixa ficaria negativo em ${cashflowDateLabel(data.projectedNegative.date)} (faltam ${money.format(data.projectedNegative.shortfall)}).`;
    }

    if (data.balance) {
      cashflowEl.balanceInfo.textContent = `Saldo de ${formatIsoDate(data.balance.date)}: ${money.format(data.balance.amount)} · informado por ${data.balance.setByName || '—'}${data.balance.ageDays ? ` há ${plural(data.balance.ageDays, 'dia', 'dias')}` : ' hoje'}.`;
    } else {
      cashflowEl.balanceInfo.textContent = 'Sem saldo informado: sem ele não existe saldo previsto nem alerta.';
    }
    document.getElementById('cashflowBalanceLine').textContent = data.balance
      ? `Saldo de ${formatIsoDate(data.balance.date)}: ${money.format(data.balance.amount)} · prazo das vendas á receber: ${plural(data.receivableDays, 'dia', 'dias')}.`
      : 'Sem saldo informado: sem ele não existe saldo previsto nem alerta.';
    if (document.activeElement !== cashflowEl.receivableDays) cashflowEl.receivableDays.value = String(data.receivableDays);
    if (!cashflowEl.balanceDate.value) cashflowEl.balanceDate.value = data.today;

    const missing = data.missing.filter(item => item.date <= lastDay.date);
    cashflowEl.missing.hidden = missing.length === 0;
    cashflowEl.missing.textContent = missing.length
      ? `${plural(missing.length, 'item sem valor não entra', 'itens sem valor não entram')} na projeção: ${missing.slice(0, 5).map(item => `${item.label} (${cashflowDateLabel(item.dueDate)})`).join(', ')}${missing.length > 5 ? '…' : ''}.`
      : '';
    cashflowEl.tableSub.textContent = range <= 30
      ? 'Um dia por linha. Clique numa linha para ver os lançamentos e de onde vêm.'
      : 'Uma semana por linha (o alerta usa o saldo de cada dia). Clique numa linha para ver os lançamentos.';
    renderCashflowRows(data);
  }

  // Resposta do servidor sem a projeção (versão antiga do servidor, por exemplo): erro claro em vez de quebrar a tela.
  function checkedCashflow(result) {
    if (!result || !Array.isArray(result.days)) throw new Error('O servidor respondeu sem a projeção. Ele pode estar numa versão antiga: reinicie o servidor e recarregue a página.');
    return result;
  }

  async function loadCashflow() {
    return; // Fluxo de caixa desabilitado: sem chamada ao servidor, sem alertas no sino e no Início
    if (!hasPermission('finance') || cashflowState.loading) return;
    cashflowState.loading = true;
    if (!cashflowState.data) renderCashflow();
    try {
      cashflowState.data = checkedCashflow(await salesAdminRequest('GET', '?view=cashflow'));
      cashflowState.error = '';
    } catch (error) {
      cashflowState.error = `Não foi possível calcular o fluxo de caixa: ${error.message}`;
    } finally {
      cashflowState.loading = false;
      renderCashflow();
    }
  }

  async function showCashflow() {
    if (!hasPermission('finance')) {
      showAccessDenied('Financeiro');
      return;
    }
    closeSidebar();
    homePage.hidden = true;
    financePage.hidden = true;
    elements.peoplePage.hidden = true;
    elements.supplierPage.hidden = true;
    moduleView.hidden = true;
    elements.invoicePage.hidden = true;
    elements.timesheetPage.hidden = true;
    elements.payrollPage.hidden = true;
    elements.contractsPage.hidden = true;
    elements.accountPage.hidden = true;
    elements.home.hidden = false;
    setSidebarSelection('cashflow');
    setError('');
    setCashflowStatus('');
    renderCashflow();
    document.getElementById('cashflowHeading').focus();
    await loadCashflow();
  }

  async function submitCashflow(button, payload, successMessage) {
    button.disabled = true;
    setCashflowStatus('Salvando…');
    try {
      cashflowState.data = checkedCashflow(await salesAdminRequest('POST', '', payload));
      cashflowState.error = '';
      setCashflowStatus(successMessage);
      renderCashflow();
      return true;
    } catch (error) {
      setCashflowStatus(error.message, false);
      return false;
    } finally {
      button.disabled = false;
    }
  }

  cashflowEl.range.addEventListener('change', () => {
    cashflowState.range = Number(cashflowEl.range.value) || 30;
    cashflowState.open.clear();
    if (cashflowState.data) renderCashflow();
  });
  cashflowEl.body.addEventListener('click', event => {
    const toggle = event.target.closest('[data-cashflow-key]');
    const row = toggle || event.target.closest('tr.cashflow-day-row')?.querySelector('[data-cashflow-key]');
    if (!row || row.disabled) return;
    const key = row.dataset.cashflowKey;
    if (cashflowState.open.has(key)) cashflowState.open.delete(key); else cashflowState.open.add(key);
    renderCashflow();
    cashflowEl.body.querySelector(`[data-cashflow-key="${key}"]`)?.focus();
  });
  // Um só botão Salvar: grava o saldo (se algo foi digitado) e o prazo (se mudou).
  cashflowEl.settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const data = cashflowState.data;
    const typed = cashflowEl.balanceAmount.value.trim();
    const days = Number(cashflowEl.receivableDays.value);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      setCashflowStatus('O prazo deve ser de 0 a 365 dias.', false);
      cashflowEl.receivableDays.focus();
      return;
    }
    const amount = typed ? parseRequiredMoney(typed) : null;
    if (typed && !Number.isFinite(amount)) {
      setCashflowStatus('Informe o valor do saldo (pode ser negativo).', false);
      cashflowEl.balanceAmount.focus();
      return;
    }
    if (typed && !cashflowEl.balanceDate.value) {
      setCashflowStatus('Informe a data do saldo.', false);
      return;
    }
    const daysChanged = !data || data.receivableDays !== days;
    if (!typed && !daysChanged) {
      setCashflowStatus('Nada para salvar: preencha o saldo ou mude o prazo.', false);
      return;
    }
    const button = cashflowEl.settingsSave;
    if (typed && !await submitCashflow(button, { action: 'saveCashflowBalance', amount, date: cashflowEl.balanceDate.value }, 'Salvo.')) return;
    if (typed) cashflowEl.balanceAmount.value = '';
    if (daysChanged) await submitCashflow(button, { action: 'saveCashflowSettings', receivableDays: days }, 'Salvo.');
  });

  // ---------- Despesas: despesas lançadas no painel ----------
  // Três origens na mesma lista: despesas digitadas ou importadas (guardadas em datasets.expenses),
  // avisos de contas pagos (bill_reminders) e parcelas das notas de entrada lançadas (Notas fiscais > Lançadas).
  // As duas últimas são calculadas na hora; o que o usuário ajusta nelas fica em expenseOverrides.
  const expense = {
    tabs: document.getElementById('expenseTabs'),
    subbar: document.getElementById('expenseSubbar'),
    entriesTab: document.getElementById('expenseEntriesTab'),
    receiptsTab: document.getElementById('expenseReceiptsTab'),
    newButton: document.getElementById('expenseNewButton'),
    exportButton: document.getElementById('expenseExportButton'),
    categoriesButton: document.getElementById('expenseCategoriesButton'),
    receiptInput: document.getElementById('expenseReceiptInput'),
    form: document.getElementById('expenseForm'),
    formTitle: document.getElementById('expenseFormTitle'),
    formSource: document.getElementById('expenseFormSource'),
    date: document.getElementById('expenseDate'),
    amount: document.getElementById('expenseAmount'),
    description: document.getElementById('expenseDescription'),
    category: document.getElementById('expenseCategory'),
    payment: document.getElementById('expensePayment'),
    payee: document.getElementById('expensePayee'),
    notes: document.getElementById('expenseNotes'),
    receiptName: document.getElementById('expenseReceiptName'),
    formReceipt: document.getElementById('expenseFormReceipt'),
    receiptOpen: document.getElementById('expenseReceiptOpen'),
    receiptRemove: document.getElementById('expenseReceiptRemove'),
    audit: document.getElementById('expenseFormAudit'),
    status: document.getElementById('expenseFormStatus'),
    remove: document.getElementById('expenseDelete'),
    cancel: document.getElementById('expenseCancel'),
    save: document.getElementById('expenseSave'),
    allocation: document.getElementById('expenseAllocation'),
    categoriesPanel: document.getElementById('expenseCategoriesPanel'),
    categoryList: document.getElementById('expenseCategoryList'),
    categoryForm: document.getElementById('expenseCategoryForm'),
    categoryInput: document.getElementById('expenseCategoryInput'),
    categoriesStatus: document.getElementById('expenseCategoriesStatus'),
    categoriesClose: document.getElementById('expenseCategoriesClose'),
    receiptsPanel: document.getElementById('expenseReceiptsPanel'),
    missingTitle: document.getElementById('expenseMissingTitle'),
    missingBody: document.getElementById('expenseMissingBody'),
    attachedTitle: document.getElementById('expenseAttachedTitle'),
    attachedBody: document.getElementById('expenseAttachedBody'),
    kpis: document.getElementById('moduleKpis'),
    tablePanel: document.getElementById('moduleTablePanel')
  };
  const RECEIPT_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
  let expenseTab = 'entries';
  let editingExpense = null; // { id, derived }
  let pendingReceipt = null; // { file } escolhido no formulário
  let removeReceipt = false;
  let receiptTargetId = null; // anexar direto da tabela

  function newExpenseId() {
    return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `exp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function restoreExpense(entry) {
    // Despesas importadas antes do campo "Favorecido": a coluna Comprovante trazia quem recebeu.
    const { payee, receipt } = ExpensesCore.payeeAndReceipt(entry);
    return {
      ...entry,
      category: canonicalExpenseCategory(entry.category),
      id: entry.id || newExpenseId(),
      source: entry.source || 'import',
      date: restoreDashboardDate(entry.date),
      payee,
      receipt,
      receiptFile: entry.receiptFile && entry.receiptFile.path ? entry.receiptFile : null
    };
  }

  function serializeReceiptFile(file) {
    return file && file.path ? { path: file.path, name: file.name || 'comprovante', type: file.type || '', size: Number(file.size) || 0 } : null;
  }

  function serializeExpense(entry) {
    const { url, ...rest } = entry;
    return { ...rest, date: serializeDateOnly(entry.date), receiptFile: serializeReceiptFile(entry.receiptFile) };
  }

  function expenseFingerprint(entry) {
    return [serializeDateOnly(entry.date), normalize(entry.description || ''), Math.round(Number(entry.amount) * 100), normalize(entry.payee || '')].join('|');
  }

  function hasExpenseReceipt(entry) {
    return Boolean(entry.receiptFile && entry.receiptFile.path) || /^https?:\/\//i.test(entry.receipt || '');
  }

  function isoToday() {
    return serializeDateOnly(new Date());
  }

  // O dia de um instante, no fuso do navegador.
  const localDayOf = timestamp => serializeDateOnly(new Date(timestamp));
  function billPaidDate(bill) {
    return ExpensesCore.billPaidDate(bill, localDayOf);
  }

  // ---------- Conta paga x despesa lançada ----------
  // Mesmo valor e data a até 3 dias: é o mesmo pagamento lançado duas vezes. Uma só candidata liga sozinho;
  // com mais de uma (ou nenhuma certeza) fica "possível duplicada" e a pessoa decide.
  const BILL_MATCH_DAYS = 3;
  const toCents = value => Math.round(Number(value) * 100);

  function billLinkedExpense(bill) {
    const id = bill.paid_at ? billLinks[bill.id] : '';
    return id ? datasets.expenses.find(entry => entry.id === id) || null : null;
  }

  function billsLinkedTo(expenseId) {
    return bills.filter(bill => bill.paid_at && billLinks[bill.id] === expenseId);
  }

  // taken/byCents podem vir prontos (possibleDuplicates calcula uma vez para todas as contas).
  function billMatchCandidates(bill, taken = null, byCents = null) {
    if (!bill.paid_at || billLinks[bill.id] === '' || expenseLinkedBills.has(bill.id) || billLinkedExpense(bill)) return [];
    const amount = billPaidAmount(bill);
    if (!(amount > 0)) return [];
    let date;
    try {
      date = restoreDashboardDate(billPaidDate(bill));
    } catch {
      return [];
    }
    taken = taken || new Set(Object.values(billLinks).filter(Boolean));
    const pool = byCents ? byCents.get(toCents(amount)) || [] : datasets.expenses;
    const gap = entry => Math.abs(Math.round((entry.date - date) / 864e5));
    return pool
      .filter(entry => entry.date instanceof Date && !taken.has(entry.id) && toCents(entry.amount) === toCents(amount) && gap(entry) <= BILL_MATCH_DAYS)
      .sort((a, b) => gap(a) - gap(b));
  }

  // Pares ainda sem decisão: { 'bill:ID': [lançadas], lançadaId: [contas] }.
  function possibleDuplicates() {
    const byBill = new Map();
    const byExpense = new Map();
    const taken = new Set(Object.values(billLinks).filter(Boolean));
    const byCents = new Map();
    datasets.expenses.forEach(entry => {
      const key = toCents(entry.amount);
      byCents.set(key, [...(byCents.get(key) || []), entry]);
    });
    bills.forEach(bill => {
      const candidates = billMatchCandidates(bill, taken, byCents);
      if (!candidates.length) return;
      byBill.set(`bill:${bill.id}`, candidates);
      candidates.forEach(entry => byExpense.set(entry.id, [...(byExpense.get(entry.id) || []), bill]));
    });
    return { byBill, byExpense };
  }

  // Liga sozinho os pares sem dúvida: a conta tem uma só candidata e essa candidata só serve a essa conta.
  async function autoLinkBills(candidateBills, onlyExpenses = null) {
    const { byBill, byExpense } = possibleDuplicates();
    const pairs = [];
    candidateBills.forEach(bill => {
      const matches = byBill.get(`bill:${bill.id}`) || [];
      if (matches.length !== 1) return;
      const [entry] = matches;
      if (onlyExpenses && !onlyExpenses.includes(entry)) return;
      if ((byExpense.get(entry.id) || []).length !== 1) return;
      pairs.push([bill, entry]);
    });
    if (!pairs.length) return { linked: [], ambiguous: candidateBills.filter(bill => (byBill.get(`bill:${bill.id}`) || []).length > 1).length };
    await saveExpenseChange(() => { pairs.forEach(([bill, entry]) => { billLinks[bill.id] = entry.id; }); });
    return { linked: pairs, ambiguous: 0 };
  }

  // Pagamento desmarcado ou editado: o vínculo/decisão antigo não vale mais para o novo valor e data.
  async function dropBillLink(billId) {
    if (!(billId in billLinks)) return;
    try {
      await saveExpenseChange(() => { delete billLinks[billId]; });
    } catch {
      // Sem salvar o vínculo some só da memória; billLinkedExpense já ignora conta pendente.
      delete billLinks[billId];
    }
  }

  function setBillLink(billId, expenseId, focusId = '') {
    return saveExpenseChange(() => {
      if (expenseId === null) delete billLinks[billId];
      else billLinks[billId] = expenseId;
    }).then(() => {
      refreshExpensesView();
      focusExpenseRow(focusId);
      setInfo(expenseId === null ? 'Vínculo desfeito: a conta paga voltou a contar como despesa.'
        : expenseId === '' ? 'Marcado como “não é duplicada”.'
          : 'Conta paga ligada à despesa lançada: agora conta uma vez só no Lucro.');
    });
  }

  function derivedExpenses() {
    const derived = ExpensesCore.derivedExpenses({
      parcels: expenseParcels,
      bills,
      overrides: expenseOverrides,
      linkedBillIds: expenseLinkedBills,
      billLinks,
      expenseIds: datasets.expenses.map(entry => entry.id)
    }, { dayOf: localDayOf });
    // O núcleo devolve datas em texto; a tela trabalha com Date.
    const out = [];
    derived.forEach(entry => {
      try {
        out.push({ ...entry, date: restoreDashboardDate(entry.date) });
      } catch {
        // data inválida: a despesa fica de fora, como antes
      }
    });
    return out;
  }

  function moduleEntries() {
    if (activeModule !== 'expenses') return datasets[activeModule];
    return [...datasets.expenses, ...derivedExpenses()].sort((a, b) => b.date - a.date);
  }

  // Atualiza as opções dos filtros mantendo o que a pessoa escolheu (inclusive "Todos os anos").
  function repopulateExpenseFilters() {
    const kept = { year: elements.year.value, month: elements.month.value, category: elements.category.value };
    const hadOptions = elements.year.options.length > 1;
    populateFiltersForActiveModule();
    if (!hadOptions) return;
    ['year', 'month', 'category'].forEach(name => {
      const select = elements[name];
      if ([...select.options].some(option => option.value === kept[name])) select.value = kept[name];
    });
  }

  function findExpense(id) {
    return moduleEntries().find(entry => entry.id === id) || null;
  }

  // Aviso curto quando o último envio das despesas para a planilha falhou. Só o administrador vê o erro e o link da fila.
  let expenseBackupNoticeLoading = false;
  async function loadExpenseBackupNotice() {
    const node = document.getElementById('expenseBackupNotice');
    if (!node || expenseBackupNoticeLoading) return;
    expenseBackupNoticeLoading = true;
    try {
      const result = await salesAdminRequest('GET', '?view=expensesBackup');
      node.replaceChildren();
      if (!result || !result.failed) {
        node.hidden = true;
        return;
      }
      node.append('As despesas não foram enviadas para a planilha de backup.');
      if (result.isAdmin) {
        if (result.lastError) node.append(` ${result.lastError}`);
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'link-button';
        link.textContent = 'Ver fila da planilha';
        link.addEventListener('click', () => showSheetQueue('expenses'));
        node.append(' ', link);
      }
      node.hidden = false;
    } catch {
      // O aviso é um extra: se a consulta falha, a tela de despesas segue sem ele.
      node.hidden = true;
    } finally {
      expenseBackupNoticeLoading = false;
    }
  }

  async function loadExpenseParcels() {
    try {
      const token = await window.gelobbPanel.accessToken();
      const response = await fetch('/api/fiscal?view=expenseParcels', {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'same-origin',
        cache: 'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'as notas de entrada não responderam');
      expenseParcels = Array.isArray(result.parcels) ? result.parcels : [];
      expenseLinkedBills = new Set(Array.isArray(result.linkedBillIds) ? result.linkedBillIds : []);
      expenseParcelsError = '';
    } catch (error) {
      expenseParcels = [];
      expenseParcelsError = `As notas de entrada não entraram agora (${error.message}).`;
    }
    refreshExpensesView();
  }

  function refreshExpensesView() {
    refreshProfitView();
    if (activeModule !== 'expenses' || moduleView.hidden) return;
    repopulateExpenseFilters();
    render();
  }

  // Salva o Financeiro; se falhar, volta ao estado anterior.
  async function saveExpenseChange(change) {
    const snapshot = {
      expenses: datasets.expenses,
      overrides: expenseOverrides,
      allocations: categoryAllocations,
      categories: expenseCategories,
      links: billLinks
    };
    datasets.expenses = datasets.expenses.map(entry => ({ ...entry }));
    expenseOverrides = JSON.parse(JSON.stringify(expenseOverrides));
    categoryAllocations = JSON.parse(JSON.stringify(categoryAllocations));
    expenseCategories = [...expenseCategories];
    billLinks = { ...billLinks };
    change();
    try {
      await saveDashboardArea('finance');
    } catch (error) {
      datasets.expenses = snapshot.expenses;
      expenseOverrides = snapshot.overrides;
      categoryAllocations = snapshot.allocations;
      expenseCategories = snapshot.categories;
      billLinks = snapshot.links;
      throw error;
    }
  }

  function checkReceiptFile(file) {
    if (!file) return 'Escolha um arquivo.';
    if (!RECEIPT_TYPES.includes(file.type)) return 'Use foto (JPG, PNG, WebP ou GIF) ou PDF.';
    if (file.size > RECEIPT_MAX_BYTES) return 'O arquivo passa de 10 MB.';
    return '';
  }

  async function uploadReceipt(file) {
    const item = await uploadPrivateFile('finance', { file });
    return { path: item.path, name: file.name, type: file.type, size: file.size };
  }

  async function openReceipt(file) {
    // Abre a janela antes de esperar o link, para o navegador não bloquear como pop-up.
    const win = window.open('about:blank', '_blank');
    try {
      const { data, error } = await supabaseClient.storage.from(dashboardFileBucket).createSignedUrl(file.path, 10 * 60);
      if (error) throw error;
      if (win) {
        win.opener = null;
        win.location.href = data.signedUrl;
      } else {
        window.location.href = data.signedUrl;
      }
    } catch (error) {
      if (win) win.close();
      setError(`Não foi possível abrir o comprovante: ${error.message || error}`);
    }
  }

  function sourceLabel(entry) {
    if (entry.source === 'nfe') return entry.paidOn ? `Nota de entrada · paga em ${formatIsoDate(entry.paidOn)}` : 'Nota de entrada · a pagar';
    if (entry.source === 'bill') return `Aviso de conta · pago em ${formatIsoDate(entry.paidOn)}`;
    return '';
  }

  function smallActionButton(label, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = danger ? 'contract-end-button' : 'contract-edit-button';
    button.textContent = label;
    return button;
  }

  function receiptCell(entry, cell) {
    if (entry.receiptFile && entry.receiptFile.path) {
      const open = smallActionButton('Abrir');
      open.title = entry.receiptFile.name || 'Comprovante';
      open.addEventListener('click', () => openReceipt(entry.receiptFile));
      cell.append(open);
    } else if (/^https?:\/\//i.test(entry.receipt || '')) {
      const link = document.createElement('a');
      link.className = 'receipt-link';
      link.href = entry.receipt;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Abrir link';
      cell.append(link);
    } else {
      const attach = smallActionButton('Anexar');
      attach.addEventListener('click', () => {
        receiptTargetId = entry.id;
        expense.receiptInput.value = '';
        expense.receiptInput.click();
      });
      cell.append(attach);
    }
  }

  let duplicateCache = null;

  // Depois de ligar/desfazer a tabela é redesenhada: devolve o foco ao primeiro botão da linha (ou à tabela).
  function focusExpenseRow(id) {
    const row = id && [...elements.rows.rows].find(item => item.dataset.expenseId === id);
    const target = row ? row.querySelector('.sales-actions button') : null;
    if (target) target.focus();
  }

  function linkAction(promise) {
    promise.catch(error => setError(error instanceof Error ? error.message : 'Não foi possível salvar o vínculo.'));
  }

  const shortText = (text, max = 28) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

  // Conta paga x lançada: avisos e ações da linha (ligar, "não é duplicada", desfazer).
  function renderDuplicateActions(entry, description, cell) {
    duplicateCache = duplicateCache || possibleDuplicates();
    const group = document.createElement('div');
    group.className = 'sales-actions-group expense-dup-actions';
    const note = text => {
      const flag = document.createElement('small');
      flag.className = 'expense-row-meta expense-row-flag';
      flag.textContent = text;
      description.append(flag);
    };
    const derivedBill = entry.source === 'bill';
    if (entry.source === 'nfe') return;
    const done = () => { if (group.children.length) cell.append(group); };
    if (derivedBill) {
      const candidates = duplicateCache.byBill.get(entry.id) || [];
      if (!candidates.length) return;
      const billId = entry.id.slice('bill:'.length);
      note(`Possível duplicada: ${candidates.length === 1 ? 'há uma despesa lançada' : `há ${candidates.length} despesas lançadas`} com o mesmo valor e data próxima. Enquanto não ligar, o valor entra duas vezes no Lucro.`);
      candidates.slice(0, 3).forEach(candidate => {
        const link = smallActionButton(`Ligar a “${shortText(candidate.description || 'lançamento')}” (${candidate.date.toLocaleDateString('pt-BR')})`);
        link.setAttribute('aria-label', `Ligar esta conta paga (${entry.description}) à despesa lançada “${candidate.description || 'lançamento'}” de ${candidate.date.toLocaleDateString('pt-BR')}`);
        link.addEventListener('click', () => linkAction(setBillLink(billId, candidate.id, candidate.id)));
        group.append(link);
      });
      const ignore = smallActionButton('Não é duplicada');
      ignore.setAttribute('aria-label', `Não é duplicada: manter a conta paga “${entry.description}” separada das despesas lançadas`);
      ignore.addEventListener('click', () => linkAction(setBillLink(billId, '', entry.id)));
      group.append(ignore);
      done();
      return;
    }
    billsLinkedTo(entry.id).forEach(bill => {
      note(`Ligada à conta paga “${bill.title}”: conta só uma vez no Lucro.`);
      const undo = smallActionButton('Desfazer vínculo');
      undo.setAttribute('aria-label', `Desfazer vínculo da despesa “${entry.description}” com a conta paga “${bill.title}”`);
      undo.addEventListener('click', () => linkAction(setBillLink(bill.id, null, entry.id)));
      group.append(undo);
    });
    const pending = duplicateCache.byExpense.get(entry.id) || [];
    if (pending.length) {
      note(`Possível duplicada de ${pending.length === 1 ? 'uma conta paga' : `${pending.length} contas pagas`} com o mesmo valor e data próxima. Enquanto não ligar, o valor entra duas vezes no Lucro.`);
      pending.slice(0, 3).forEach(bill => {
        const link = smallActionButton(`Ligar à conta “${shortText(bill.title)}”`);
        link.setAttribute('aria-label', `Ligar a despesa “${entry.description}” de ${entry.date.toLocaleDateString('pt-BR')} à conta paga “${bill.title}”`);
        link.addEventListener('click', () => linkAction(setBillLink(bill.id, entry.id, entry.id)));
        group.append(link);
      });
      const ignore = smallActionButton('Não é duplicada');
      ignore.setAttribute('aria-label', `Não é duplicada: a despesa “${entry.description}” é diferente de ${pending.length === 1 ? 'a conta paga' : 'as contas pagas'} “${pending.map(bill => bill.title).join('”, “')}”`);
      ignore.addEventListener('click', () => linkAction(saveExpenseChange(() => { pending.forEach(bill => { billLinks[bill.id] = ''; }); }).then(() => { refreshExpensesView(); focusExpenseRow(entry.id); setInfo('Marcado como “não é duplicada”.'); })));
      group.append(ignore);
    }
    done();
  }

  function renderExpenseRow(entry) {
    const row = elements.rows.insertRow();
    row.insertCell().textContent = entry.date.toLocaleDateString('pt-BR');
    row.dataset.expenseId = entry.id;
    const description = row.insertCell();
    const body = document.createElement('div');
    description.append(body);
    const title = document.createElement('div');
    title.textContent = entry.description || '—';
    body.append(title);
    const extra = [entry.payee, sourceLabel(entry)].filter(Boolean).join(' · ');
    if (extra) {
      const small = document.createElement('small');
      small.className = 'expense-row-meta';
      small.textContent = extra;
      body.append(small);
    }
    const category = row.insertCell();
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = entry.category;
    category.append(badge);
    row.insertCell().textContent = entry.payment || '—';
    const amount = row.insertCell();
    amount.className = 'amount';
    amount.textContent = money.format(entry.amount);
    receiptCell(entry, row.insertCell());
    const actions = row.insertCell();
    actions.className = 'sales-actions';
    const group = document.createElement('div');
    group.className = 'sales-actions-group';
    const edit = smallActionButton('Editar');
    edit.addEventListener('click', () => openExpenseForm(entry));
    group.append(edit);
    actions.append(group);
    renderDuplicateActions(entry, body, actions);
  }

  function renderExpenseReceipts(entries) {
    if (expense.receiptsPanel.hidden) return;
    const missing = entries.filter(entry => !hasExpenseReceipt(entry));
    const attached = entries.filter(hasExpenseReceipt);
    expense.missingTitle.textContent = `Sem comprovante (${number.format(missing.length)})`;
    expense.attachedTitle.textContent = `Com comprovante (${number.format(attached.length)})`;
    const fill = (body, list, columns, emptyText) => {
      body.replaceChildren();
      if (!list.length) {
        const row = body.insertRow();
        const cell = row.insertCell();
        cell.colSpan = 5;
        cell.className = 'empty-row';
        cell.textContent = emptyText;
        return;
      }
      list.slice(0, 500).forEach(entry => {
        const row = body.insertRow();
        row.insertCell().textContent = entry.date.toLocaleDateString('pt-BR');
        row.insertCell().textContent = entry.description || '—';
        row.insertCell().textContent = columns(entry);
        const amount = row.insertCell();
        amount.className = 'amount';
        amount.textContent = money.format(entry.amount);
        const actions = row.insertCell();
        actions.className = 'sales-actions';
        const group = document.createElement('div');
        group.className = 'sales-actions-group';
        receiptCell(entry, group);
        if (hasExpenseReceipt(entry) && entry.receiptFile) {
          const change = smallActionButton('Trocar');
          change.addEventListener('click', () => {
            receiptTargetId = entry.id;
            expense.receiptInput.value = '';
            expense.receiptInput.click();
          });
          group.append(change);
        }
        actions.append(group);
      });
    };
    fill(expense.missingBody, missing, entry => entry.payee || '—', 'Todas as despesas do período têm comprovante.');
    fill(expense.attachedBody, attached, entry => (entry.receiptFile ? entry.receiptFile.name : 'Link'), 'Nenhum comprovante anexado no período.');
  }

  function setExpenseTab(tab, rerender = true) {
    expenseTab = tab;
    const receipts = tab === 'receipts';
    expense.entriesTab.setAttribute('aria-selected', String(!receipts));
    expense.receiptsTab.setAttribute('aria-selected', String(receipts));
    expense.receiptsPanel.hidden = !receipts || activeModule !== 'expenses';
    expense.kpis.hidden = receipts && activeModule === 'expenses';
    elements.chartGrid.hidden = receipts && activeModule === 'expenses';
    expense.tablePanel.hidden = receipts && activeModule === 'expenses';
    if (rerender && activeModule === 'expenses') render();
  }

  // Anexo direto pela tabela (Anexar / Trocar).
  async function attachReceiptFromTable() {
    const file = expense.receiptInput.files && expense.receiptInput.files[0];
    const id = receiptTargetId;
    receiptTargetId = null;
    if (!file || !id) return;
    const problem = checkReceiptFile(file);
    if (problem) {
      setError(problem);
      return;
    }
    const entry = findExpense(id);
    if (!entry) return;
    setInfo('Enviando o comprovante…');
    try {
      const uploaded = await uploadReceipt(file);
      const previous = entry.receiptFile;
      await saveExpenseChange(() => applyExpenseUpdate(entry, { receiptFile: uploaded }));
      if (previous && previous.path) deletePrivateFile(previous.path).catch(() => {});
      setInfo(`Comprovante anexado em “${entry.description}”.`);
      render();
    } catch (error) {
      setError(error.message || 'Não foi possível anexar o comprovante.');
    }
  }

  // Aplica campos numa despesa: guardada (datasets.expenses) ou calculada (expenseOverrides).
  function applyExpenseUpdate(entry, changes) {
    const stamp = { updatedBy: currentUser ? currentUser.email : '', updatedAt: new Date().toISOString() };
    if (entry.source === 'nfe' || entry.source === 'bill') {
      const allowed = ['category', 'payment', 'payee', 'notes', 'receiptFile', 'allocation'];
      const current = expenseOverrides[entry.id] || {};
      const next = { ...current, ...stamp };
      allowed.forEach(field => { if (field in changes) next[field] = field === 'receiptFile' ? serializeReceiptFile(changes[field]) : changes[field]; });
      expenseOverrides[entry.id] = next;
      return;
    }
    datasets.expenses = datasets.expenses.map(item => (item.id === entry.id ? { ...item, ...changes, ...stamp } : item));
  }

  function fillCategorySelect(selected) {
    const list = [...expenseCategories];
    if (selected && !list.includes(selected)) list.push(selected);
    expense.category.replaceChildren(new Option('Escolha a categoria', ''), ...list.map(item => new Option(item, item)));
    expense.category.value = selected || '';
  }

  // "Destino do custo" da despesa no Lucro mensal. Vazio = o destino da categoria.
  function fillAllocationSelect(selected) {
    const options = [new Option('Padrão da categoria', ''), new Option(DESTINATION_LABELS.shared, ProfitCalc.SHARED), new Option(DESTINATION_LABELS.general, ProfitCalc.GENERAL)];
    productsState.list.filter(product => product.active || `${ProfitCalc.PRODUCT_PREFIX}${product.key}` === selected)
      .forEach(product => options.push(new Option(`Só ${product.name}`, `${ProfitCalc.PRODUCT_PREFIX}${product.key}`)));
    if (selected && !options.some(option => option.value === selected)) options.push(new Option(destinationLabel(selected), selected));
    expense.allocation.replaceChildren(...options);
    expense.allocation.value = selected || '';
  }

  function syncReceiptControls(file) {
    const current = removeReceipt ? null : file;
    if (pendingReceipt) expense.receiptName.textContent = `${pendingReceipt.name} (novo)`;
    else expense.receiptName.textContent = current ? current.name || 'Comprovante' : 'Nenhum arquivo';
    expense.receiptOpen.hidden = !current || Boolean(pendingReceipt);
    expense.receiptRemove.hidden = !(current || pendingReceipt);
  }

  function openExpenseForm(entry) {
    expense.categoriesPanel.hidden = true;
    editingExpense = entry ? { id: entry.id, derived: entry.source === 'nfe' || entry.source === 'bill' } : null;
    pendingReceipt = null;
    removeReceipt = false;
    expense.formReceipt.value = '';
    const derived = Boolean(editingExpense && editingExpense.derived);
    expense.formTitle.textContent = entry ? 'Editar despesa' : 'Nova despesa';
    expense.formSource.hidden = !derived;
    expense.formSource.textContent = derived
      ? `${sourceLabel(entry)}. Data, valor e descrição vêm de ${entry.source === 'nfe' ? 'Notas fiscais > Lançadas' : 'Avisos de contas'} e só mudam lá.`
      : '';
    expense.date.value = entry ? serializeDateOnly(entry.date) : isoToday();
    expense.amount.value = entry ? formatMoneyInput(entry.amount) : '';
    expense.description.value = entry ? entry.description || '' : '';
    [expense.date, expense.amount, expense.description].forEach(field => { field.disabled = derived; });
    fillCategorySelect(entry ? entry.category : '');
    fillAllocationSelect(entry && entry.allocation ? entry.allocation : '');
    if (!productsState.loaded) loadProducts().then(() => { if (!expense.form.hidden) fillAllocationSelect(expense.allocation.value); }).catch(() => {});
    const payments = [...expense.payment.options].map(option => option.value);
    if (entry && entry.payment && !payments.includes(entry.payment)) expense.payment.add(new Option(entry.payment, entry.payment));
    expense.payment.value = entry ? entry.payment || '' : '';
    expense.payee.value = entry ? entry.payee || '' : '';
    expense.notes.value = entry ? entry.notes || '' : '';
    syncReceiptControls(entry ? entry.receiptFile : null);
    const audit = [];
    if (entry && entry.createdBy) audit.push(`Lançada por ${entry.createdBy}${entry.createdAt ? ` em ${new Date(entry.createdAt).toLocaleString('pt-BR')}` : ''}`);
    if (entry && entry.updatedBy) audit.push(`alterada por ${entry.updatedBy}${entry.updatedAt ? ` em ${new Date(entry.updatedAt).toLocaleString('pt-BR')}` : ''}`);
    expense.audit.textContent = audit.join('; ');
    expense.remove.hidden = !entry || derived;
    expense.status.textContent = '';
    expense.form.hidden = false;
    expense.form.scrollIntoView({ block: 'nearest' });
    (derived ? expense.category : expense.date).focus();
  }

  function closeExpenseForm() {
    editingExpense = null;
    pendingReceipt = null;
    expense.form.hidden = true;
  }

  async function submitExpenseForm(event) {
    event.preventDefault();
    const say = (message, tone) => {
      expense.status.textContent = message;
      expense.status.style.color = tone === 'error' ? '#b42318' : tone === 'ok' ? '#1f7a4f' : '';
    };
    const entry = editingExpense ? findExpense(editingExpense.id) : null;
    if (editingExpense && !entry) {
      say('Esta despesa não existe mais. Feche e atualize a tela.', 'error');
      return;
    }
    const derived = Boolean(editingExpense && editingExpense.derived);
    const category = expense.category.value;
    if (!category) return say('Escolha a categoria.', 'error');
    let date = null;
    let amount = null;
    const description = expense.description.value.trim().replace(/\s+/g, ' ');
    if (!derived) {
      date = expense.date.value ? parseDate(expense.date.value) : null;
      if (!date) return say('Informe a data.', 'error');
      amount = parseRequiredMoney(expense.amount.value);
      if (!(amount > 0)) return say('Informe um valor maior que zero.', 'error');
      if (!description) return say('Informe a descrição.', 'error');
    }
    expense.save.disabled = true;
    say(pendingReceipt ? 'Enviando o comprovante…' : 'Salvando…');
    try {
      let receiptFile = entry ? entry.receiptFile : null;
      const previousFile = receiptFile;
      if (pendingReceipt) receiptFile = await uploadReceipt(pendingReceipt);
      else if (removeReceipt) receiptFile = null;
      const fields = {
        category,
        payment: expense.payment.value,
        payee: expense.payee.value.trim().replace(/\s+/g, ' '),
        notes: expense.notes.value.trim(),
        allocation: expense.allocation.value,
        receiptFile
      };
      await saveExpenseChange(() => {
        if (entry) {
          applyExpenseUpdate(entry, derived ? fields : { ...fields, date, amount, description });
        } else {
          datasets.expenses = [{
            id: newExpenseId(),
            source: 'manual',
            date,
            description,
            amount,
            receipt: '',
            ...fields,
            createdBy: currentUser ? currentUser.email : '',
            createdAt: new Date().toISOString(),
            updatedBy: '',
            updatedAt: ''
          }, ...datasets.expenses];
        }
      });
      if (previousFile && previousFile.path && previousFile.path !== (receiptFile && receiptFile.path)) {
        deletePrivateFile(previousFile.path).catch(() => {});
      }
      closeExpenseForm();
      setInfo(entry ? 'Despesa atualizada.' : 'Despesa lançada.');
      repopulateExpenseFilters();
      render();
    } catch (error) {
      say(error.message || 'Não foi possível salvar a despesa.', 'error');
    } finally {
      expense.save.disabled = false;
    }
  }

  async function deleteExpense() {
    const entry = editingExpense ? findExpense(editingExpense.id) : null;
    if (!entry || editingExpense.derived) return;
    if (!window.confirm(`Excluir a despesa “${entry.description}” de ${money.format(entry.amount)}? O comprovante anexado também será apagado.`)) return;
    expense.remove.disabled = true;
    try {
      await saveExpenseChange(() => {
        datasets.expenses = datasets.expenses.filter(item => item.id !== entry.id);
      });
      if (entry.receiptFile && entry.receiptFile.path) deletePrivateFile(entry.receiptFile.path).catch(() => {});
      closeExpenseForm();
      setInfo('Despesa excluída.');
      repopulateExpenseFilters();
      render();
    } catch (error) {
      expense.status.textContent = error.message || 'Não foi possível excluir.';
    } finally {
      expense.remove.disabled = false;
    }
  }

  // ---------- Categorias ----------
  function renderCategoryList() {
    expense.categoryList.replaceChildren(...expenseCategories.map(category => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = category;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'contract-end-button';
      remove.textContent = 'Tirar';
      remove.setAttribute('aria-label', `Tirar a categoria ${category}`);
      remove.addEventListener('click', () => changeCategories(expenseCategories.filter(item2 => item2 !== category), `Categoria “${category}” retirada da lista.`));
      item.append(label, remove);
      return item;
    }));
  }

  async function changeCategories(next, message) {
    if (!next.length) {
      expense.categoriesStatus.textContent = 'A lista precisa ter pelo menos uma categoria.';
      return;
    }
    try {
      await saveExpenseChange(() => { expenseCategories = next; });
      expense.categoriesStatus.textContent = message;
      renderCategoryList();
    } catch (error) {
      expense.categoriesStatus.textContent = error.message || 'Não foi possível salvar as categorias.';
    }
  }

  // ---------- Exportar no formato do modelo (Lançamentos + Resumo) ----------
  async function exportExpenses() {
    if (!window.XLSX && !(await xlsxReady)) {
      setError('Não foi possível carregar o gerador de planilhas. Tente de novo.');
      return;
    }
    const entries = filteredEntries().slice().sort((a, b) => a.date - b.date);
    if (!entries.length) {
      setError('Não há despesas no período escolhido para exportar.');
      return;
    }
    const rows = entries.map(entry => ({
      Data: entry.date,
      'Descrição': entry.description,
      Categoria: entry.category,
      'Forma de pagamento': entry.payment,
      'Valor (R$)': Math.round(entry.amount * 100) / 100,
      'Comprovante (link/nome)': entry.payee || (/^https?:\/\//i.test(entry.receipt || '') ? entry.receipt : ''),
      'Observações': entry.notes || '',
      Anexo: entry.receiptFile ? entry.receiptFile.name : '',
      Origem: entry.source === 'nfe' ? 'Nota de entrada' : entry.source === 'bill' ? 'Aviso de conta' : 'Lançamento'
    }));
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet(rows, { cellDates: true });
    sheet['!cols'] = [{ wch: 12 }, { wch: 36 }, { wch: 18 }, { wch: 18 }, { wch: 12 }, { wch: 30 }, { wch: 30 }, { wch: 24 }, { wch: 16 }];
    Object.keys(sheet).filter(ref => /^A\d+$/.test(ref) && ref !== 'A1').forEach(ref => { sheet[ref].z = 'dd/mm/yyyy'; });
    const byMonth = new Map();
    const byCategory = new Map();
    entries.forEach(entry => {
      const month = `${entry.date.getFullYear()}-${String(entry.date.getMonth() + 1).padStart(2, '0')}`;
      byMonth.set(month, (byMonth.get(month) || 0) + entry.amount);
      byCategory.set(entry.category, (byCategory.get(entry.category) || 0) + entry.amount);
    });
    const total = entries.reduce((sum, entry) => sum + entry.amount, 0);
    const summary = [
      ['CONTROLE DE GASTOS'],
      [elements.period.textContent],
      [],
      ['Total no período (R$)', Math.round(total * 100) / 100, '', 'Quantidade de lançamentos', entries.length],
      [],
      ['Mês', 'Gastos (R$)', '', 'Categoria', 'Gastos (R$)']
    ];
    const months = [...byMonth].sort((a, b) => a[0].localeCompare(b[0]));
    const categories = [...byCategory].sort((a, b) => b[1] - a[1]);
    for (let i = 0; i < Math.max(months.length, categories.length); i++) {
      const [month, monthValue] = months[i] || [];
      const [category, categoryValue] = categories[i] || [];
      summary.push([
        month ? `${monthNames[Number(month.slice(5)) - 1]}/${month.slice(0, 4)}` : '',
        month ? Math.round(monthValue * 100) / 100 : '',
        '',
        category || '',
        category ? Math.round(categoryValue * 100) / 100 : ''
      ]);
    }
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(summary), 'Resumo');
    XLSX.utils.book_append_sheet(book, sheet, 'Lançamentos');
    const name = `Controle_Gastos ${elements.year.value || 'todos'}${elements.month.value === '' ? '' : `-${String(Number(elements.month.value) + 1).padStart(2, '0')}`}.xlsx`;
    XLSX.writeFile(book, name);
  }

  expense.newButton.addEventListener('click', () => openExpenseForm(null));
  expense.cancel.addEventListener('click', closeExpenseForm);
  expense.form.addEventListener('submit', submitExpenseForm);
  expense.remove.addEventListener('click', deleteExpense);
  expense.formReceipt.addEventListener('change', () => {
    const file = expense.formReceipt.files && expense.formReceipt.files[0];
    const problem = file ? checkReceiptFile(file) : '';
    if (problem) {
      expense.status.textContent = problem;
      expense.formReceipt.value = '';
      return;
    }
    pendingReceipt = file || null;
    removeReceipt = false;
    const entry = editingExpense ? findExpense(editingExpense.id) : null;
    syncReceiptControls(entry ? entry.receiptFile : null);
  });
  expense.receiptOpen.addEventListener('click', () => {
    const entry = editingExpense ? findExpense(editingExpense.id) : null;
    if (entry && entry.receiptFile) openReceipt(entry.receiptFile);
  });
  expense.receiptRemove.addEventListener('click', () => {
    pendingReceipt = null;
    removeReceipt = true;
    expense.formReceipt.value = '';
    const entry = editingExpense ? findExpense(editingExpense.id) : null;
    syncReceiptControls(entry ? entry.receiptFile : null);
  });
  expense.receiptInput.addEventListener('change', attachReceiptFromTable);
  expense.exportButton.addEventListener('click', exportExpenses);

  // ---------- Exportar o mês para o contador (um Excel: Resumo, Despesas, Notas emitidas, Notas de entrada, Folha) ----------
  const accountant = {
    dialog: document.getElementById('accountantDialog'),
    form: document.getElementById('accountantForm'),
    month: document.getElementById('accountantMonth'),
    status: document.getElementById('accountantStatus'),
    submit: document.getElementById('accountantSubmit'),
    cancel: document.getElementById('accountantCancel'),
    button: document.getElementById('accountantExportButton')
  };

  // Mês sugerido: o filtro de Despesas, se um mês estiver escolhido; senão o mês passado (o que o contador costuma pedir).
  function accountantDefaultMonth() {
    if (elements.year.value && elements.month.value !== '') return `${elements.year.value}-${String(Number(elements.month.value) + 1).padStart(2, '0')}`;
    const now = new Date();
    return profitMonthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  }

  async function fetchFiscalMonth(view, month) {
    const token = await window.gelobbPanel.accessToken();
    const response = await fetch(`/api/fiscal?view=${view}&month=${encodeURIComponent(month)}`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'sem resposta');
    // Só as notas do mês pedido (não depende de a API filtrar).
    return (Array.isArray(result.notes) ? result.notes : []).filter(note => String(note.issuedAt || '').slice(0, 7) === month);
  }

  async function buildAccountantWorkbook(month) {
    if (!window.XLSX && !(await xlsxReady)) throw new Error('Não foi possível carregar o gerador de planilhas. Tente de novo.');
    if (!window.AccountantExport) throw new Error('O módulo de exportação não carregou. Recarregue a página.');
    const warnings = [];
    const [issuedResult, incomingResult] = await Promise.allSettled([fetchFiscalMonth('notes', month), fetchFiscalMonth('incoming', month)]);
    if (issuedResult.status === 'rejected') warnings.push(`Notas emitidas não entraram (${issuedResult.reason.message}).`);
    if (incomingResult.status === 'rejected') warnings.push(`Notas de entrada não entraram (${incomingResult.reason.message}).`);
    if (expenseParcelsError) warnings.push(expenseParcelsError);
    const pack = window.AccountantExport.buildMonthPackage({
      month,
      expenses: [...datasets.expenses, ...derivedExpenses()],
      issued: issuedResult.status === 'fulfilled' ? issuedResult.value : null,
      incoming: incomingResult.status === 'fulfilled' ? incomingResult.value : null,
      payroll: payrollBillsForMonth(month),
      warnings,
      generatedAt: new Date()
    });
    const book = XLSX.utils.book_new();
    pack.sheets.forEach(item => {
      const sheet = item.aoa ? XLSX.utils.aoa_to_sheet(item.aoa) : XLSX.utils.json_to_sheet(item.rows, { cellDates: true });
      if (item.widths) sheet['!cols'] = item.widths.map(wch => ({ wch }));
      if (item.dateColumn) Object.keys(sheet).filter(ref => new RegExp(`^${item.dateColumn}\\d+$`).test(ref) && ref !== `${item.dateColumn}1`).forEach(ref => { sheet[ref].z = 'dd/mm/yyyy'; });
      XLSX.utils.book_append_sheet(book, sheet, item.name);
    });
    XLSX.writeFile(book, pack.fileName);
    return pack;
  }

  accountant.button.addEventListener('click', () => {
    accountant.status.textContent = '';
    accountant.status.classList.remove('is-error');
    accountant.month.value = accountantDefaultMonth();
    accountant.dialog.showModal();
    accountant.month.focus();
  });
  accountant.cancel.addEventListener('click', () => accountant.dialog.close());
  accountant.form.addEventListener('submit', async event => {
    event.preventDefault();
    const month = accountant.month.value.trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      accountant.month.setAttribute('aria-invalid', 'true');
      accountant.status.classList.add('is-error');
      accountant.status.textContent = 'Informe o mês no formato AAAA-MM, por exemplo 2026-11.';
      accountant.month.focus();
      return;
    }
    accountant.month.removeAttribute('aria-invalid');
    accountant.submit.disabled = true;
    accountant.status.classList.remove('is-error');
    accountant.status.textContent = 'Gerando o Excel…';
    try {
      const pack = await buildAccountantWorkbook(month);
      accountant.dialog.close();
      const counts = pack.counts;
      const part = (value, singular, plural) => (value === null ? `${plural} indisponíveis` : plural && value !== 1 ? `${number.format(value)} ${plural}` : `${number.format(value)} ${singular}`);
      setInfo(`Fechamento de ${window.AccountantExport.monthLabel(month)} gerado (${pack.fileName}): ${part(counts.expenses, 'despesa', 'despesas')}, ${part(counts.issued, 'nota emitida', 'notas emitidas')}, ${part(counts.incoming, 'nota de entrada', 'notas de entrada')} e ${part(counts.payroll, 'conta da folha', 'contas da folha')}.${pack.warnings.length ? ` Atenção: ${pack.warnings.join(' ')}` : ''}`);
    } catch (error) {
      accountant.status.classList.add('is-error');
      accountant.status.textContent = error instanceof Error ? error.message : 'Não foi possível gerar o Excel.';
    } finally {
      accountant.submit.disabled = false;
    }
  });
  expense.categoriesButton.addEventListener('click', () => {
    closeExpenseForm();
    expense.categoriesStatus.textContent = '';
    renderCategoryList();
    expense.categoriesPanel.hidden = false;
    expense.categoryInput.focus();
  });
  expense.categoriesClose.addEventListener('click', () => { expense.categoriesPanel.hidden = true; });
  expense.categoryForm.addEventListener('submit', event => {
    event.preventDefault();
    const value = canonicalExpenseCategory(expense.categoryInput.value.trim().replace(/\s+/g, ' '));
    if (!value) return;
    if (expenseCategories.some(item => normalize(item) === normalize(value))) {
      expense.categoriesStatus.textContent = `“${value}” já está na lista.`;
      return;
    }
    expense.categoryInput.value = '';
    changeCategories([...expenseCategories, value], `Categoria “${value}” adicionada.`);
  });
  // Nota de entrada lançada ou desfeita em Notas fiscais > Lançadas: atualiza as parcelas e os avisos.
  document.addEventListener('gelobb:incoming-changed', async () => {
    if (!hasPermission('finance')) return;
    await loadBills();
    loadExpenseParcels();
  });
  expense.entriesTab.addEventListener('click', () => setExpenseTab('entries'));
  expense.receiptsTab.addEventListener('click', () => setExpenseTab('receipts'));

  elements.upload.addEventListener('click', () => elements.input.click());
  elements.input.addEventListener('change', event => importWorkbook(event.target.files?.[0]));
  const renderFromFirstPage = () => {
    currentPage = 1;
    render();
  };
  elements.year.addEventListener('change', renderFromFirstPage);
  elements.month.addEventListener('change', renderFromFirstPage);
  elements.category.addEventListener('change', renderFromFirstPage);
  elements.paymentFilter.addEventListener('change', renderFromFirstPage);
  elements.search.addEventListener('input', renderFromFirstPage);
  elements.pageSize.addEventListener('change', renderFromFirstPage);
  elements.previousPage.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage -= 1;
      render();
    }
  });
  elements.nextPage.addEventListener('click', () => {
    currentPage += 1;
    render();
  });

  let dragDepth = 0;
  document.addEventListener('dragenter', event => {
    event.preventDefault();
    dragDepth += 1;
    elements.overlay.classList.add('visible');
  });
  document.addEventListener('dragover', event => event.preventDefault());
  document.addEventListener('dragleave', event => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) elements.overlay.classList.remove('visible');
  });
  document.addEventListener('drop', event => {
    event.preventDefault();
    dragDepth = 0;
    elements.overlay.classList.remove('visible');
    const files = [...(event.dataTransfer?.files || [])].filter(item => /\.(xlsx|xls|csv)$/i.test(item.name));
    if (!files.length) setError('Solte um arquivo .xlsx, .xls ou .csv para importar.');
    else if (!salesApp.header.hidden) attachSalesFiles(files);
    else if (!moduleView.hidden) importWorkbook(files[0]);
  });
  // ---------- Rotas (router.js) ----------
  function selectedTab(tabs) {
    const found = Object.entries(tabs).find(([, id]) => document.getElementById(id).getAttribute('aria-selected') === 'true');
    return found ? found[0] : '';
  }

  // Chave da tela aberta: seção, ou seção:aba quando não é a primeira aba.
  function currentRouteKey() {
    const tabs = {
      purchases: () => expenseTab,
      sales: () => salesView,
      invoice: () => selectedTab({ issued: 'invoiceIssuedTab', launched: 'invoiceLaunchedTab', control: 'invoiceControlTab' }),
      bills: () => billsView,
      account: () => selectedTab({ details: 'accountDetailsTab', users: 'accountUsersTab', settings: 'accountSettingsTab' }),
      sheetQueue: () => sheetQueueState.tab
    };
    const tab = tabs[currentSection] ? tabs[currentSection]() : '';
    const firstTabs = ['', 'entries', 'summary', 'issued', 'list', 'details', 'queue'];
    return firstTabs.includes(tab) ? currentSection : `${currentSection}:${tab}`;
  }

  function openRoute(key) {
    const [section, tab] = key.split(':');
    const openers = {
      main: showHome,
      finance: () => showFinanceHome(false),
      profit: showProfit,
      purchases: () => showModule('expenses'),
      sales: () => showSales(tab || 'summary'),
      invoice: () => showPlaceholder('invoice'),
      bills: showBills,
      people: () => showPeopleHome(false),
      persons: showPersons,
      timesheet: () => showPlaceholder('timesheet'),
      payroll: () => showPlaceholder('payroll'),
      appAccess: showAppAccess,
      supplierManagement: () => showSupplierHome(false),
      supplierContracts: () => showPlaceholder('supplierContracts'),
      account: showAccountPage,
      audit: showAudit,
      sheetQueue: () => showSheetQueue(tab || 'queue')
    };
    openers[section]();
    // Sem permissão, a tela pedida dá lugar ao Início com o aviso.
    if (currentSection !== section) return;
    if (section === 'purchases') setExpenseTab(tab || 'entries');
    if (section === 'invoice' && tab) setInvoiceTab(tab);
    if (section === 'bills') setBillsView(tab || 'list');
    if (section === 'account' && tab) {
      const allowed = tab === 'users' ? currentUser.isAdmin : visibleSettingsSections().length > 0;
      if (!allowed) showAccessDenied(tab === 'users' ? 'Usuários e permissões' : 'Configurações');
      else setAccountView(tab);
    }
  }

  // ---------- Filtros que vão para a URL ----------
  // Só seletores e períodos. Buscas de texto e escolhas de pessoa ficam de fora, para não expor dados pessoais.
  function controlFilter(param, id, options = {}) {
    const element = document.getElementById(id);
    const checkbox = element.type === 'checkbox';
    const get = () => checkbox ? (element.checked ? '1' : '') : element.value;
    const shape = { month: /^\d{4}-\d{2}$/, date: /^\d{4}-\d{2}-\d{2}$/ }[element.type];
    return {
      param,
      element,
      get,
      shown: get,
      set: value => { if (checkbox) element.checked = value === '1'; else element.value = value; },
      // Lista ainda sem opções não invalida o que a URL pediu.
      ready: () => checkbox ? true : shape ? element.value !== '' : element.options.length > 1,
      valid: value => checkbox ? value === '' || value === '1'
        : shape ? shape.test(value) && (!element.max || value <= element.max)
          : [...element.options].some(option => option.value === value),
      fallback: () => checkbox ? '' : element.options && element.options.length ? element.options[0].value : '',
      encode: value => value,
      decode: text => text,
      commit: element.commit || (element.commit = () => element.dispatchEvent(new Event('change', { bubbles: true }))),
      ...options
    };
  }

  // Opções montadas a partir dos dados: só valem depois que eles chegam.
  const loaded = id => () => {
    const select = document.getElementById(id);
    return !select.disabled && select.options.length > 1;
  };
  const todayMonth = () => todayDateValue().slice(0, 7);
  const dated = (param, id, fallback) => controlFilter(param, id, { fallback, ready: () => true });

  // Filtros com botão "Filtrar": a URL mostra o que foi aplicado, não o que está só digitado.
  function formFilter(param, id, form, applied) {
    const element = document.getElementById(id);
    return controlFilter(param, id, {
      element: form,
      ...(element.type === 'date' ? { ready: () => true } : {}),
      fallback: () => '',
      shown: () => (applied() ?? element.value),
      commit: form.commit || (form.commit = () => form.requestSubmit())
    });
  }

  function contractStateFilter() {
    const values = ['active', 'scheduled', 'ended', 'suspended'];
    return {
      param: 'situacao',
      element: null,
      ready: () => true,
      valid: value => values.includes(value),
      get: () => contractViewFilters.suppliers,
      shown: () => contractViewFilters.suppliers,
      set: value => {
        contractViewFilters.suppliers = value;
        renderContractRecords();
      },
      fallback: () => 'active',
      encode: value => value,
      decode: text => text,
      commit: () => {}
    };
  }

  function entryFilters() {
    const month = controlFilter('mes', 'monthFilter', {
      ready: loaded('monthFilter'),
      fallback: () => '',
      // Na URL o mês vai de 1 a 12.
      encode: value => value === '' ? '' : String(Number(value) + 1),
      decode: text => /^([1-9]|1[0-2])$/.test(text) ? String(Number(text) - 1) : text
    });
    const year = controlFilter('ano', 'yearFilter', {
      ready: loaded('yearFilter'),
      // O padrão é o ano mais recente; "todos" é uma escolha.
      fallback: () => document.getElementById('yearFilter').options[1]?.value ?? '',
      encode: value => value || 'todos',
      decode: text => text === 'todos' ? '' : text
    });
    return [year, month];
  }

  function routeFilters(key) {
    const sheetQueue = () => [
      formFilter('de', 'sheetQueueFrom', sheetQueueEls.form, () => sheetQueueState.applied?.from),
      formFilter('ate', 'sheetQueueTo', sheetQueueEls.form, () => sheetQueueState.applied?.to)
    ];
    const sheetQueueStatus = () => formFilter('situacao', 'sheetQueueStatus', sheetQueueEls.form, () => sheetQueueState.applied?.status);
    const category = param => controlFilter(param, 'categoryFilter', { ready: loaded('categoryFilter') });
    const expenses = () => [...entryFilters(), category('categoria')];
    const builders = {
      purchases: expenses,
      'purchases:receipts': expenses,
      sales: () => [...entryFilters(), category('regiao'), controlFilter('pagamento', 'paymentFilter')],
      'sales:closing': () => [dated('dia', 'salesClosingDate', saoPauloToday)],
      profit: () => [
        controlFilter('mes', 'profitMonth', { ready: () => document.getElementById('profitMonth').value !== '', fallback: todayMonth }),
        controlFilter('grupo', 'profitGroup', { ready: loaded('profitGroup') })
      ],
      bills: () => [
        controlFilter('mes', 'billsMonthFilter', { ready: loaded('billsMonthFilter') }),
        controlFilter('situacao', 'billsStatusFilter')
      ],
      invoice: () => [dated('mes', 'fiscalMonth', todayMonth)],
      'invoice:launched': () => [dated('mes', 'incomingMonth', todayMonth), controlFilter('situacao', 'incomingFilter')],
      'invoice:control': () => [controlFilter('ano', 'controlYear'), controlFilter('situacao', 'controlReceivableFilter')],
      persons: () => [controlFilter('arquivadas', 'personsShowArchived')],
      timesheet: () => [dated('mes', 'timesheetMonth', todayMonth)],
      payroll: () => [dated('mes', 'payrollMonth', todayMonth)],
      supplierContracts: () => [contractStateFilter()],
      audit: () => [
        formFilter('tipo', 'auditType', auditEls.form, () => auditState.filters?.entityType),
        formFilter('de', 'auditFrom', auditEls.form, () => auditState.filters?.from),
        formFilter('ate', 'auditTo', auditEls.form, () => auditState.filters?.to)
      ],
      sheetQueue: () => [sheetQueueStatus(), ...sheetQueue()],
      'sheetQueue:expenses': () => [sheetQueueStatus(), ...sheetQueue()],
      'sheetQueue:log': sheetQueue
    };
    return builders[key] ? builders[key]() : [];
  }

  // Fichas, formulários e janelas que o "voltar" fecha, de cima para baixo.
  function routeOverlays() {
    const dialogs = [...document.querySelectorAll('dialog')].map(dialog => ({
      isOpen: () => dialog.open,
      // Como a tecla Esc: quem trata o "cancel" pode impedir o fechamento (gravação em andamento).
      close: () => { if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close(); }
    }));
    const panels = [
      ['billsPopover', 'billsCloseButton'],
      ['contractFormCard', 'cancelContractButton'],
      ['salesEditForm', 'salesEditCancel'],
      ['receivableForm', 'receivableCancel'],
      ['billEditForm', 'billEditCancel'],
      ['billPayForm', 'billPayCancel'],
      ['expenseForm', 'expenseCancel'],
      ['expenseCategoriesPanel', 'expenseCategoriesClose'],
      ['productForm', 'productCancel'],
      ['fiscalCancelForm', 'fiscalCancelClose'],
      ['fiscalCorrectionForm', 'fiscalCorrectionClose'],
      ['fiscalForm', 'fiscalFormCancel'],
      ['incomingDetail', 'incomingDetailClose'],
      ['controlReceivableForm', 'controlReceivableCancel'],
      ['personDetailPanel', 'personBackButton']
    ].map(([panelId, buttonId]) => ({
      isOpen: () => {
        const panel = document.getElementById(panelId);
        return !panel.hidden && panel.getClientRects().length > 0;
      },
      close: () => document.getElementById(buttonId).click()
    }));
    return [...dialogs, ...panels];
  }

  initializeAuthentication().finally(() => {
    document.body.classList.remove('auth-checking');
  });
})();
