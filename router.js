// Rotas do painel: uma URL por tela e aba, para o Web Analytics medir cada uma.
// Os filtros das listas vão na query (?ano=2025), sem criar passo no histórico e fora do que o Analytics recebe.
// Este arquivo cuida do histórico do navegador e das visitas; o app.js diz qual tela está aberta, como abrir cada uma
// e quais filtros ela tem.
(root => {
  const appName = 'Gelo B&B';
  const loginPath = '/entrar';
  const returnKey = 'postLoginRoute';
  const signedOutKey = 'signedOut';
  // [caminho, chave da tela (seção ou seção:aba), título]
  const routes = [
    ['/', 'main', ''],
    ['/financeiro', 'finance', 'Financeiro'],
    ['/financeiro/lucro-mensal', 'profit', 'Lucro mensal'],
    ['/financeiro/despesas', 'purchases', 'Despesas'],
    ['/financeiro/despesas/comprovantes', 'purchases:receipts', 'Despesas: Comprovantes'],
    ['/financeiro/vendas', 'sales', 'Vendas'],
    ['/financeiro/vendas/fechamento', 'sales:closing', 'Vendas: Fechamento do dia'],
    ['/financeiro/vendas/planilhas', 'sales:sources', 'Vendas: Planilhas'],
    ['/financeiro/notas-fiscais', 'invoice', 'Notas fiscais'],
    ['/financeiro/notas-fiscais/lancadas', 'invoice:launched', 'Notas fiscais: Lançadas'],
    ['/financeiro/notas-fiscais/controle', 'invoice:control', 'Notas fiscais: Controle'],
    ['/financeiro/contas-a-pagar', 'bills', 'Contas a pagar'],
    ['/financeiro/contas-a-pagar/recorrentes', 'bills:series', 'Contas a pagar: Recorrentes'],
    ['/gestao-de-pessoas', 'people', 'Gestão de pessoas'],
    ['/gestao-de-pessoas/pessoas', 'persons', 'Pessoas'],
    ['/gestao-de-pessoas/folha-de-ponto', 'timesheet', 'Folha de ponto'],
    ['/gestao-de-pessoas/folha-de-pagamentos', 'payroll', 'Folha de pagamentos'],
    ['/gestao-de-pessoas/acessos-ao-app', 'appAccess', 'Acessos ao app'],
    ['/gestao-de-fornecedores', 'supplierManagement', 'Gestão de fornecedores'],
    ['/gestao-de-fornecedores/contratos', 'supplierContracts', 'Contratos de fornecedores'],
    ['/conta', 'account', 'Minha conta'],
    ['/conta/usuarios', 'account:users', 'Usuários e permissões'],
    ['/conta/configuracoes', 'account:settings', 'Configurações'],
    ['/conta/historico', 'audit', 'Histórico de alterações'],
    ['/conta/fila-da-planilha', 'sheetQueue', 'Fila da planilha'],
    ['/conta/fila-da-planilha/despesas', 'sheetQueue:expenses', 'Fila da planilha: Despesas'],
    ['/conta/fila-da-planilha/conferencia', 'sheetQueue:log', 'Fila da planilha: Conferência diária']
  ].map(([path, key, title]) => ({ path, key, title }));

  const normalize = path => path.replace(/\/+$/, '') || '/';
  const findByPath = path => routes.find(route => route.path === normalize(path));
  const findByKey = key => routes.find(route => route.key === key);

  // O Analytics recebe só o caminho.
  const withoutQuery = url => url.split(/[?#]/)[0];

  if (typeof module !== 'undefined') module.exports = { routes, findByPath, findByKey, withoutQuery };
  if (!root.document) return;

  const { document, history, location, sessionStorage } = root;
  // Fila do Web Analytics. O envio automático está desligado no index.html: só as visitas daqui são contadas.
  root.va = root.va || function () { (root.vaq = root.vaq || []).push(arguments); };
  root.va('beforeSend', event => ({ ...event, url: withoutQuery(event.url) }));

  let lastTracked = '';
  function show(path, title) {
    document.title = title ? `${title} · ${appName}` : appName;
    if (path === lastTracked) return;
    lastTracked = path;
    root.va('pageview', { path, route: path });
  }

  let app = null;
  let applying = false;
  let replaceNext = false;
  let goingBack = false;
  let firstOpenPending = false;
  let syncTimer = 0;

  // ---------- Filtros na query ----------
  // Cada filtro: { param, ready(), valid(v), get(), shown(), set(v), fallback(), encode(v), decode(texto), element, commit() }.
  // "wanted" guarda o que a URL pediu e ainda não coube no controle (opções que dependem de dados que estão chegando).
  let wanted = new Map();
  let filterKey = '';
  let committing = false;
  const changed = new Set();

  function readQuery(key) {
    const params = new URLSearchParams(location.search);
    filterKey = key;
    changed.clear();
    wanted = new Map(app.filters(key).map(filter => [filter.param, params.has(filter.param) ? params.get(filter.param) : null]));
  }

  // Põe nos controles o que dá. Sem parâmetro na URL, o filtro volta ao padrão.
  function fillControls() {
    app.filters(filterKey).forEach(filter => {
      if (!wanted.has(filter.param) || !filter.ready()) return;
      const raw = wanted.get(filter.param);
      const value = raw === null ? filter.fallback() : filter.decode(raw);
      if (!filter.valid(value)) {
        wanted.delete(filter.param);
        return;
      }
      if (filter.get() !== value) {
        filter.set(value);
        changed.add(filter.param);
      }
    });
  }

  // Depois que a tela abriu: avisa quem usa o controle, uma vez por formulário, e dá o pedido por atendido.
  function commitFilters() {
    if (!wanted.size) return;
    fillControls();
    const commits = new Set();
    app.filters(filterKey).forEach(filter => {
      if (!wanted.has(filter.param) || !filter.ready()) return;
      const raw = wanted.get(filter.param);
      if (filter.get() !== (raw === null ? filter.fallback() : filter.decode(raw))) return;
      wanted.delete(filter.param);
      if (changed.delete(filter.param)) commits.add(filter.commit);
    });
    committing = true;
    try {
      commits.forEach(commit => commit());
    } finally {
      committing = false;
    }
  }

  function queryFor(key) {
    const query = new URLSearchParams([...new URLSearchParams(location.search)].filter(([name]) => name.startsWith('qa-')));
    app.filters(key).forEach(filter => {
      const pending = wanted.get(filter.param);
      if (typeof pending === 'string') query.set(filter.param, pending);
      else if (filter.ready() && filter.shown() !== filter.fallback()) query.set(filter.param, filter.encode(filter.shown()));
    });
    const text = query.toString();
    return text ? `?${text}` : '';
  }

  // Quem mexe no filtro manda mais que a URL.
  function onFilterTouched(event) {
    if (!app || committing) return;
    app.filters(filterKey).forEach(filter => {
      if (filter.element && filter.element.contains(event.target)) wanted.delete(filter.param);
    });
  }

  // Fichas, formulários e janelas não têm rota: ocupam uma entrada repetida no histórico, que o "voltar" consome.
  const openOverlays = () => app.overlays().filter(overlay => overlay.isOpen());

  // Espera o clique terminar: o sino, por exemplo, só fecha depois que o menu já trocou a tela.
  function scheduleSync() {
    if (!syncTimer) syncTimer = root.setTimeout(() => { syncTimer = 0; sync(); });
  }

  function sync() {
    if (!app || applying || goingBack) return;
    // Tela sem rota (ex.: Fluxo de caixa, desativado) não muda a URL nem conta como visita ao Início.
    const route = findByKey(app.currentKey());
    if (!route) return;
    if (route.key !== filterKey) {
      filterKey = route.key;
      wanted.clear();
      changed.clear();
    }
    commitFilters();
    const overlayOpen = openOverlays().length > 0;
    const replace = replaceNext;
    replaceNext = false;
    const url = route.path + queryFor(route.key);
    if (normalize(location.pathname) !== route.path) {
      const reuse = replace || Boolean(history.state && history.state.overlay);
      history[reuse ? 'replaceState' : 'pushState'](null, '', url);
    } else if (location.pathname + location.search !== url) history.replaceState(history.state, '', url);
    show(route.path, route.title);
    const onOverlayEntry = Boolean(history.state && history.state.overlay);
    if (overlayOpen && !onOverlayEntry) history.pushState({ overlay: true }, '', url);
    else if (!overlayOpen && onOverlayEntry) goBackSilently();
  }

  function goBackSilently() {
    goingBack = true;
    history.back();
  }

  // Abre a tela do caminho atual. Rota inexistente ou sem permissão vira "/" sem sobrar no histórico.
  function openCurrentPath() {
    const route = findByPath(location.pathname);
    history.replaceState(null, '', location.pathname + location.search);
    applying = true;
    try {
      // Nada fica aberto ao trocar de tela pelo histórico, nem o que tinha ficado esquecido na tela de destino.
      openOverlays().forEach(overlay => overlay.close());
      // Os filtros entram antes, para a tela já carregar com eles, e de novo depois, pelo que dependia dela.
      readQuery(route ? route.key : 'main');
      fillControls();
      app.open(route ? route.key : 'main');
      openOverlays().forEach(overlay => overlay.close());
    } finally {
      applying = false;
    }
    replaceNext = true;
    sync();
  }

  function onPopState() {
    if (!app) return;
    if (goingBack) {
      goingBack = false;
      if (firstOpenPending) {
        firstOpenPending = false;
        openCurrentPath();
      } else sync();
      return;
    }
    const open = openOverlays();
    // "Avançar" até uma entrada de janela já fechada: não há o que reabrir.
    if (!open.length && history.state && history.state.overlay) {
      goBackSilently();
      return;
    }
    const screen = findByKey(app.currentKey());
    if (open.length && screen && normalize(location.pathname) === screen.path) {
      // Só fecha o que está por cima; sync() recoloca a entrada se ainda houver algo aberto.
      open[0].close();
      sync();
      return;
    }
    openCurrentPath();
  }

  root.GeloRouter = Object.freeze({
    loginPath,
    // Sem sessão: guarda a tela pedida e mostra o login em /entrar.
    toLogin() {
      app = null;
      const route = findByPath(location.pathname);
      // Depois de sair, "voltar" no navegador não escolhe a tela do próximo login.
      const navigation = root.performance.getEntriesByType('navigation')[0];
      const backAfterSignOut = sessionStorage.getItem(signedOutKey) && navigation && navigation.type === 'back_forward';
      if (route && route.path !== '/' && !backAfterSignOut) sessionStorage.setItem(returnKey, route.path + location.search);
      history.replaceState(null, '', loginPath);
      show(loginPath, 'Entrar');
    },
    signedOut() {
      sessionStorage.removeItem(returnKey);
      sessionStorage.setItem(signedOutKey, '1');
    },
    // adapter: { currentKey(), open(key), filters(key), overlays() } — overlays() na ordem de cima para baixo.
    start(adapter) {
      const path = normalize(location.pathname);
      if (path === '/' || path === loginPath) {
        history.replaceState(null, '', (sessionStorage.getItem(returnKey) || '/') + location.search);
      }
      sessionStorage.removeItem(returnKey);
      sessionStorage.removeItem(signedOutKey);
      app = adapter;
      root.addEventListener('popstate', onPopState);
      // Toda troca de tela, aba ou janela mexe em um destes atributos.
      // childList e disabled: opções de filtro que chegam com os dados.
      new MutationObserver(scheduleSync).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open', 'aria-selected', 'disabled'] });
      ['change', 'submit', 'reset', 'click'].forEach(type => {
        document.addEventListener(type, onFilterTouched, true);
        document.addEventListener(type, scheduleSync, true);
      });
      // Recarregou com uma janela aberta: sai da entrada dela antes de abrir a tela.
      if (history.state && history.state.overlay) {
        firstOpenPending = true;
        goBackSilently();
      } else openCurrentPath();
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
