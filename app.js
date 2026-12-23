/* Main Application Logic for دفتر الأقساط PWA (IndexedDB + Service Worker + Install Flow) */
(function () {
  // ---------- Date & Number Helpers ----------
  function getTodayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function addMonths(dateStr, months) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    const totalMonths = (m - 1) + months;
    const targetYear = y + Math.floor(totalMonths / 12);
    const targetMonth = ((totalMonths % 12) + 12) % 12;
    const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
    const targetDay = Math.min(d, maxDay);
    return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
  }

  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(n) {
    return new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(n) || 0) + ' ' + state.currency;
  }

  function formatNum(n) {
    return new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(n) || 0);
  }

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined) return 'غير متاح';
    if (bytes < 1024) return bytes + ' بايت';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch (e) { return '—'; }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function uid() {
    return 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  // ---------- Schedule & Stats ----------
  function buildSchedule(salePrice, downPayment, count, firstDate, existingList) {
    const financed = Math.max(0, round2(salePrice - downPayment));
    const n = Math.max(1, parseInt(count, 10) || 1);
    const baseAmount = Math.floor((financed / n) * 100) / 100;
    const items = [];
    let running = 0;

    const existingMap = new Map();
    if (Array.isArray(existingList)) {
      existingList.forEach(item => existingMap.set(item.number, item));
    }

    for (let i = 0; i < n; i++) {
      const num = i + 1;
      const dueDate = addMonths(firstDate, i);
      const isLast = i === n - 1;
      const amount = isLast ? round2(financed - running) : baseAmount;
      running = round2(running + amount);

      const prev = existingMap.get(num);
      let paidAmount = 0, paid = false, paidDate = '', note = '';
      if (prev) {
        paidAmount = Math.min(amount, round2(Number(prev.paidAmount) || 0));
        if (prev.paid && paidAmount === 0 && amount > 0) paidAmount = amount;
        paid = amount > 0 ? paidAmount >= amount - 0.009 : true;
        if (paid) paidAmount = amount;
        paidDate = prev.paidDate || '';
        note = prev.note || '';
      }
      items.push({ number: num, dueDate, amount, paidAmount, paid, paidDate, note });
    }
    return items;
  }

  function getInstallmentStatus(inst, todayStr) {
    const amt = round2(inst.amount);
    const paidAmt = round2(inst.paidAmount);
    if (paidAmt >= amt - 0.009 && (amt > 0 || inst.paid)) {
      return { key: 'paid', label: 'مسدد', cls: 'badge-success' };
    }
    if (paidAmt > 0 && paidAmt < amt) {
      if (inst.dueDate < todayStr) return { key: 'partial-overdue', label: 'جزئي (متأخر)', cls: 'badge-error' };
      return { key: 'partial', label: 'سداد جزئي', cls: 'badge-warning' };
    }
    if (inst.dueDate < todayStr) return { key: 'overdue', label: 'متأخر', cls: 'badge-error' };
    if (inst.dueDate === todayStr) return { key: 'due-today', label: 'مستحق اليوم', cls: 'badge-warning' };
    return { key: 'upcoming', label: 'قادم', cls: 'badge-muted' };
  }

  function computeContractStats(c, todayStr) {
    const financed = Math.max(0, round2(c.salePrice - (c.downPayment || 0)));
    const profit = round2(c.salePrice - c.costPrice);
    const marginPct = c.costPrice > 0 ? round2((profit / c.costPrice) * 100) : 0;

    let paidFromInstallments = 0, paidCount = 0, overdueCount = 0, overdueAmount = 0, nextDue = null;
    c.installments.forEach(inst => {
      const amt = round2(inst.amount);
      const p = Math.min(amt, round2(inst.paidAmount || 0));
      paidFromInstallments = round2(paidFromInstallments + p);
      const rem = round2(amt - p);
      if (rem <= 0.009) {
        paidCount++;
      } else {
        if (inst.dueDate < todayStr) {
          overdueCount++;
          overdueAmount = round2(overdueAmount + rem);
        }
        if (!nextDue || inst.dueDate < nextDue.dueDate) nextDue = inst;
      }
    });

    const totalPaid = round2((c.downPayment || 0) + paidFromInstallments);
    const remaining = Math.max(0, round2(financed - paidFromInstallments));
    const progressPct = financed > 0 ? Math.min(100, Math.round((paidFromInstallments / financed) * 100)) : 100;

    let status = { key: 'active', label: 'جاري السداد', cls: 'badge-primary' };
    if (remaining <= 0.009) status = { key: 'paid', label: 'مسدد بالكامل', cls: 'badge-success' };
    else if (overdueCount > 0) status = { key: 'overdue', label: `متأخر (${overdueCount})`, cls: 'badge-error' };

    const lastDate = c.installments.length ? c.installments[c.installments.length - 1].dueDate : c.firstDate;
    return {
      financed, profit, marginPct, paidFromInstallments, totalPaid, remaining,
      paidCount, totalCount: c.installments.length, overdueCount, overdueAmount,
      nextDue, progressPct, status, lastDate
    };
  }

  // ---------- Seed Data ----------
  function createDemoState() {
    const today = getTodayStr();
    const mkDate = (offsetMonths, day) => {
      const d = new Date(today + 'T00:00:00');
      d.setDate(1);
      d.setMonth(d.getMonth() + offsetMonths);
      const max = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, max));
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    const c1Start = mkDate(-4, 1);
    const c1Inst = buildSchedule(4600, 600, 8, c1Start);
    for (let i = 0; i < 4; i++) { c1Inst[i].paid = true; c1Inst[i].paidAmount = c1Inst[i].amount; c1Inst[i].paidDate = c1Inst[i].dueDate; }

    const c2Start = mkDate(-2, 15);
    const c2Inst = buildSchedule(3000, 0, 10, c2Start);
    for (let i = 0; i < 2; i++) { c2Inst[i].paid = true; c2Inst[i].paidAmount = c2Inst[i].amount; c2Inst[i].paidDate = c2Inst[i].dueDate; }
    c2Inst[2].paidAmount = 150; c2Inst[2].paid = false; c2Inst[2].paidDate = today; c2Inst[2].note = 'دفعة أولى من القسط';

    const c3Start = mkDate(-6, 10);
    const c3Inst = buildSchedule(2300, 500, 6, c3Start);
    c3Inst.forEach(item => { item.paid = true; item.paidAmount = item.amount; item.paidDate = item.dueDate; });

    const c4Start = mkDate(0, Math.min(28, Math.max(1, new Date(today + 'T00:00:00').getDate() + 5)));
    const c4Inst = buildSchedule(1950, 150, 6, c4Start);
    const now = Date.now();

    return {
      shopName: 'دفتر الأقساط',
      currency: 'د.ل',
      nextAccNum: 1005,
      contracts: [
        { id: uid(), sortOrder: now - 1, accountNumber: '1001', customerName: 'محمد علي الترهوني', phone: '0912345678', address: 'طرابلس - حي الأندلس', itemName: 'هاتف آيفون 15 برو 256GB', costPrice: 3800, salePrice: 4600, downPayment: 600, installmentCount: 8, firstDate: c1Start, lastDate: c1Inst[c1Inst.length - 1].dueDate, notes: 'ضمان سنة - تسديد شهري أول الشهر', createdAt: c1Start, installments: c1Inst },
        { id: uid(), sortOrder: now - 2, accountNumber: '1002', customerName: 'سالمة حسن الفيتوري', phone: '0925551234', address: 'بنغازي - الفويهات', itemName: 'ثلاجة سامسونج 22 قدم', costPrice: 2400, salePrice: 3000, downPayment: 0, installmentCount: 10, firstDate: c2Start, lastDate: c2Inst[c2Inst.length - 1].dueDate, notes: 'كفيل: حسن الفيتوري', createdAt: c2Start, installments: c2Inst },
        { id: uid(), sortOrder: now - 3, accountNumber: '1003', customerName: 'أحمد إبراهيم الورفلي', phone: '0918765432', address: 'مصراتة - وسط المدينة', itemName: 'تلفزيون LG سمارت 65 بوصة', costPrice: 1850, salePrice: 2300, downPayment: 500, installmentCount: 6, firstDate: c3Start, lastDate: c3Inst[c3Inst.length - 1].dueDate, notes: 'تم السداد بالكامل قبل الموعد', createdAt: c3Start, installments: c3Inst },
        { id: uid(), sortOrder: now - 4, accountNumber: '1004', customerName: 'خالد مصطفى المصراتي', phone: '0943219876', address: 'الزاوية - الطريق الساحلي', itemName: 'مكيف سبليت 24000 BTU', costPrice: 1500, salePrice: 1950, downPayment: 150, installmentCount: 6, firstDate: c4Start, lastDate: c4Inst[c4Inst.length - 1].dueDate, notes: 'شامل التركيب', createdAt: today, installments: c4Inst }
      ]
    };
  }

  // ---------- App State ----------
  let state = { shopName: 'دفتر الأقساط', currency: 'د.ل', nextAccNum: 1001, contracts: [] };
  let activeTab = 'customers';
  let activeContractId = null;
  let statusFilter = 'all';
  let dueFilter = 'all';
  let confirmCallback = null;
  let deferredInstallPrompt = null;
  let waitingSW = null;

  // ---------- UI Helpers ----------
  function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    const cls = type === 'error' ? 'badge-error' : type === 'warning' ? 'badge-warning' : 'badge-success';
    el.className = 'toast-item';
    el.style.borderColor = type === 'error' ? 'var(--error)' : type === 'warning' ? 'var(--warning)' : 'var(--success)';
    el.innerHTML = `<span class="badge badge-sq ${cls}">${type === 'error' ? '!' : '✓'}</span><span>${escapeHtml(message)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  function openConfirm(title, message, onConfirm, okLabel = 'تأكيد') {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;
    document.getElementById('btn-confirm-ok').textContent = okLabel;
    confirmCallback = onConfirm;
    document.getElementById('modal-confirm').classList.remove('hidden');
  }

  function closeConfirm() {
    document.getElementById('modal-confirm').classList.add('hidden');
    confirmCallback = null;
  }

  function updateDBStatusBadge(mode) {
    const dot = document.getElementById('db-status-dot');
    const label = document.getElementById('db-status-label');
    if (mode === 'indexeddb') {
      dot.style.color = 'var(--success)';
      label.textContent = 'محفوظ محلياً في IndexedDB • يعمل دون إنترنت';
    } else if (mode === 'localstorage') {
      dot.style.color = 'var(--warning)';
      label.textContent = 'وضع احتياطي (localStorage)';
    } else {
      dot.style.color = 'var(--error)';
      label.textContent = 'تخزين مؤقت بالذاكرة فقط';
    }
  }

  function syncHeaderSettings() {
    const name = state.shopName || 'دفتر الأقساط';
    document.getElementById('header-shop-name').textContent = name;
    document.getElementById('print-shop-title').textContent = name;
    document.getElementById('setting-shop-name').value = name;
    document.getElementById('setting-currency').value = state.currency || 'د.ل';

    const sel = document.getElementById('currency-select');
    if (state.currency && !Array.from(sel.options).some(o => o.value === state.currency)) {
      const opt = document.createElement('option');
      opt.value = state.currency;
      opt.textContent = state.currency;
      sel.appendChild(opt);
    }
    sel.value = state.currency;
  }

  // ---------- PWA Install & Service Worker ----------
  function isRunningStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isIOS() {
    return /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');
  }

  function setupPWA() {
    const installBtn = document.getElementById('btn-install-app');
    const banner = document.getElementById('install-banner');
    const modalInstallBtn = document.getElementById('btn-install-now-from-modal');

    if (isRunningStandalone()) {
      installBtn.classList.add('hidden');
      banner.classList.add('hidden');
      return;
    }

    // Show subtle install button on non-standalone devices
    installBtn.classList.remove('hidden');

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn.classList.remove('hidden');
      modalInstallBtn.classList.remove('hidden');
      try {
        if (!sessionStorage.getItem('qist_install_dismissed')) {
          banner.classList.remove('hidden');
        }
      } catch (err) {
        banner.classList.remove('hidden');
      }
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
      banner.classList.add('hidden');
      modalInstallBtn.classList.add('hidden');
      showToast('تم تثبيت «دفتر الأقساط» بنجاح على جهازك!');
    });

    const triggerInstall = async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          showToast('جاري تثبيت التطبيق...');
        }
        deferredInstallPrompt = null;
        banner.classList.add('hidden');
        modalInstallBtn.classList.add('hidden');
      } else {
        document.getElementById('modal-install').classList.remove('hidden');
      }
    };

    installBtn.addEventListener('click', triggerInstall);
    document.getElementById('btn-banner-install').addEventListener('click', triggerInstall);
    modalInstallBtn.addEventListener('click', triggerInstall);
    document.getElementById('btn-banner-dismiss').addEventListener('click', () => {
      banner.classList.add('hidden');
      try { sessionStorage.setItem('qist_install_dismissed', '1'); } catch (e) { /* ignore */ }
    });

    // Show iOS guide banner hint gently if not installed
    if (isIOS()) {
      installBtn.title = 'طريقة إضافة التطبيق إلى الشاشة الرئيسية';
    }

    // Register Service Worker (only over http/https)
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js', { scope: './' })
        .then((reg) => {
          if (reg.waiting) {
            waitingSW = reg.waiting;
            document.getElementById('update-banner').classList.remove('hidden');
          }
          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                waitingSW = newWorker;
                document.getElementById('update-banner').classList.remove('hidden');
              }
            });
          });
        })
        .catch(() => { /* silently ignore inside sandboxed viewers */ });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
    }

    document.getElementById('btn-apply-update').addEventListener('click', () => {
      if (waitingSW) waitingSW.postMessage({ type: 'SKIP_WAITING' });
    });
  }

  // ---------- Navigation ----------
  function switchTab(tab) {
    activeTab = tab;
    activeContractId = null;

    document.getElementById('view-customers').classList.toggle('hidden', tab !== 'customers');
    document.getElementById('view-due').classList.toggle('hidden', tab !== 'due');
    document.getElementById('view-reports').classList.toggle('hidden', tab !== 'reports');
    document.getElementById('view-detail').classList.add('hidden');
    document.getElementById('main-nav').classList.remove('hidden');

    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tab));
    renderAll();
  }

  function openContractDetail(id) {
    activeContractId = id;
    document.getElementById('view-customers').classList.add('hidden');
    document.getElementById('view-due').classList.add('hidden');
    document.getElementById('view-reports').classList.add('hidden');
    document.getElementById('main-nav').classList.add('hidden');
    document.getElementById('view-detail').classList.remove('hidden');
    renderDetail();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- Render: Counters ----------
  function updateNavCounts() {
    const today = getTodayStr();
    document.getElementById('nav-count-customers').textContent = state.contracts.length;
    let overdueInstallments = 0;
    state.contracts.forEach(c => {
      c.installments.forEach(inst => {
        if (round2(inst.amount - (inst.paidAmount || 0)) > 0.009 && inst.dueDate < today) overdueInstallments++;
      });
    });
    const badge = document.getElementById('nav-count-overdue');
    badge.textContent = overdueInstallments;
    badge.classList.toggle('hidden', overdueInstallments === 0);
  }

  // ---------- Render: Customers ----------
  function renderCustomers() {
    const today = getTodayStr();
    let totalSales = 0, totalCost = 0, totalCollected = 0, totalRemaining = 0, totalOverdueAmt = 0;

    state.contracts.forEach(c => {
      const s = computeContractStats(c, today);
      totalSales = round2(totalSales + c.salePrice);
      totalCost = round2(totalCost + c.costPrice);
      totalCollected = round2(totalCollected + s.totalPaid);
      totalRemaining = round2(totalRemaining + s.remaining);
      totalOverdueAmt = round2(totalOverdueAmt + s.overdueAmount);
    });
    const totalProfit = round2(totalSales - totalCost);

    document.getElementById('kpi-strip').innerHTML = `
      <div class="surface-card card-pad">
        <span class="kpi-label">إجمالي المبيعات</span>
        <span class="kpi-value tabular-nums">${formatMoney(totalSales)}</span>
        <span class="kpi-sub tabular-nums">التكلفة: ${formatMoney(totalCost)}</span>
      </div>
      <div class="surface-card card-pad">
        <span class="kpi-label">صافي الربح</span>
        <span class="kpi-value tabular-nums" style="color:${totalProfit >= 0 ? 'var(--success)' : 'var(--error)'};">${formatMoney(totalProfit)}</span>
        <span class="kpi-sub tabular-nums">النسبة: ${totalCost > 0 ? round2((totalProfit / totalCost) * 100) + '%' : '—'}</span>
      </div>
      <div class="surface-card card-pad">
        <span class="kpi-label">إجمالي المحصّل</span>
        <span class="kpi-value tabular-nums" style="color:var(--primary);">${formatMoney(totalCollected)}</span>
        <span class="kpi-sub">شامل الدفعات المقدمة</span>
      </div>
      <div class="surface-card card-pad">
        <span class="kpi-label">المتبقي للتحصيل</span>
        <span class="kpi-value tabular-nums">${formatMoney(totalRemaining)}</span>
        <span class="kpi-sub">${state.contracts.length} عقد مسجّل</span>
      </div>
      <div class="surface-card card-pad kpi-span-2">
        <span class="kpi-label">أقساط متأخرة</span>
        <span class="kpi-value tabular-nums" style="color:${totalOverdueAmt > 0 ? 'var(--error)' : 'var(--success)'};">${formatMoney(totalOverdueAmt)}</span>
        <span class="kpi-sub">${totalOverdueAmt > 0 ? 'بحاجة للمتابعة' : 'لا توجد متأخرات'}</span>
      </div>
    `;

    const q = document.getElementById('search-input').value.trim().toLowerCase();
    document.getElementById('btn-clear-search').classList.toggle('hidden', q.length === 0);

    const filtered = state.contracts
      .map(c => ({ c, s: computeContractStats(c, today) }))
      .filter(({ c, s }) => {
        if (statusFilter !== 'all' && s.status.key !== statusFilter) return false;
        if (!q) return true;
        return `${c.accountNumber} ${c.customerName} ${c.phone} ${c.itemName} ${c.address || ''}`.toLowerCase().includes(q);
      });

    document.getElementById('search-result-meta').textContent =
      q || statusFilter !== 'all'
        ? `عرض ${filtered.length} من أصل ${state.contracts.length} عقد`
        : `إجمالي العقود المسجّلة: ${state.contracts.length}`;

    const tbody = document.getElementById('contracts-tbody');
    const cards = document.getElementById('contracts-cards');
    const empty = document.getElementById('contracts-empty');

    if (filtered.length === 0) {
      tbody.innerHTML = '';
      cards.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    tbody.innerHTML = filtered.map(({ c, s }) => `
      <tr class="row-hover cursor-pointer" data-open-id="${escapeHtml(c.id)}">
        <td><span class="badge badge-muted badge-sq tabular-nums">#${escapeHtml(c.accountNumber)}</span></td>
        <td>
          <div class="font-semibold">${escapeHtml(c.customerName)}</div>
          <div class="text-xs text-muted tabular-nums" dir="ltr" style="text-align:right;">${escapeHtml(c.phone)}</div>
        </td>
        <td style="max-width:170px;" class="truncate" title="${escapeHtml(c.itemName)}">${escapeHtml(c.itemName)}</td>
        <td class="tabular-nums" style="white-space:nowrap;">
          <div class="text-xs text-muted">تكلفة: ${formatNum(c.costPrice)}</div>
          <div class="font-semibold">بيع: ${formatMoney(c.salePrice)}</div>
        </td>
        <td class="tabular-nums font-semibold" style="white-space:nowrap; color:${s.profit >= 0 ? 'var(--success)' : 'var(--error)'};">${formatMoney(s.profit)}</td>
        <td style="min-width:125px;">
          <div class="flex-between text-xs tabular-nums" style="margin-bottom:4px;">
            <span>${s.paidCount} / ${s.totalCount}</span>
            <span class="text-muted">${s.progressPct}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${s.progressPct}%; background:${s.remaining <= 0.009 ? 'var(--success)' : 'var(--primary)'};"></div></div>
        </td>
        <td class="text-xs tabular-nums" style="white-space:nowrap;">
          <div class="text-muted">أول: ${escapeHtml(c.firstDate)}</div>
          <div class="font-semibold">آخر: ${escapeHtml(s.lastDate)}</div>
        </td>
        <td class="font-bold tabular-nums" style="white-space:nowrap;">${formatMoney(s.remaining)}</td>
        <td><span class="badge ${s.status.cls}">${s.status.label}</span></td>
        <td class="end" data-stop-prop="1" style="white-space:nowrap;">
          <div style="display:inline-flex; gap:5px;">
            <button data-action="open" data-id="${escapeHtml(c.id)}" class="badge badge-primary badge-sq cursor-pointer" style="padding:5px 9px;">الجدول</button>
            <button data-action="edit" data-id="${escapeHtml(c.id)}" class="btn-secondary btn-icon" title="تعديل">✎</button>
            <button data-action="delete" data-id="${escapeHtml(c.id)}" class="badge badge-error badge-sq cursor-pointer" style="padding:5px 8px;" title="حذف">🗑</button>
          </div>
        </td>
      </tr>
    `).join('');

    cards.innerHTML = filtered.map(({ c, s }) => `
      <div class="surface-card card-pad stack-sm cursor-pointer" data-open-id="${escapeHtml(c.id)}">
        <div class="flex-between" style="align-items:flex-start; flex-wrap:nowrap;">
          <div style="min-width:0;">
            <div class="flex-row" style="gap:6px; flex-wrap:nowrap;">
              <span class="badge badge-muted badge-sq tabular-nums">#${escapeHtml(c.accountNumber)}</span>
              <strong class="truncate" style="font-size:14px;">${escapeHtml(c.customerName)}</strong>
            </div>
            <p class="text-xs text-muted" style="margin:4px 0 0;">${escapeHtml(c.itemName)} • <span class="tabular-nums">${escapeHtml(c.phone)}</span></p>
          </div>
          <span class="badge ${s.status.cls}">${s.status.label}</span>
        </div>
        <div class="form-grid-3" style="grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; padding-top:8px; border-top:1px solid var(--card-border); font-size:12px;">
          <div><span class="kpi-label">البيع / الربح</span><strong class="tabular-nums">${formatNum(c.salePrice)}</strong> <span class="tabular-nums" style="color:var(--success);">(+${formatNum(s.profit)})</span></div>
          <div><span class="kpi-label">المتبقي</span><strong class="tabular-nums">${formatMoney(s.remaining)}</strong></div>
          <div><span class="kpi-label">آخر قسط</span><strong class="tabular-nums">${escapeHtml(s.lastDate)}</strong></div>
        </div>
        <div>
          <div class="flex-between text-xs text-muted tabular-nums" style="margin-bottom:4px;">
            <span>تم تسديد ${s.paidCount} من ${s.totalCount} أقساط</span>
            <span>${s.progressPct}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${s.progressPct}%; background:${s.remaining <= 0.009 ? 'var(--success)' : 'var(--primary)'};"></div></div>
        </div>
      </div>
    `).join('');
  }

  // ---------- Render: Contract Detail ----------
  function renderDetail() {
    const c = state.contracts.find(x => x.id === activeContractId);
    if (!c) { switchTab('customers'); return; }
    const today = getTodayStr();
    const s = computeContractStats(c, today);
    document.getElementById('print-date').textContent = today;

    document.getElementById('detail-content').innerHTML = `
      <div class="surface-card card-pad stack">
        <div class="flex-between" style="align-items:flex-start;">
          <div>
            <div class="flex-row">
              <span class="badge badge-primary badge-sq tabular-nums">حساب #${escapeHtml(c.accountNumber)}</span>
              <h2 style="margin:0; font-size:19px;">${escapeHtml(c.customerName)}</h2>
              <span class="badge ${s.status.cls}">${s.status.label}</span>
            </div>
            <div class="flex-row text-xs text-muted mt-1" style="gap:14px;">
              <span>الهاتف: <strong style="color:var(--foreground);" class="tabular-nums">${escapeHtml(c.phone)}</strong></span>
              <span>السلعة: <strong style="color:var(--foreground);">${escapeHtml(c.itemName)}</strong></span>
              ${c.address ? `<span>العنوان: <strong style="color:var(--foreground);">${escapeHtml(c.address)}</strong></span>` : ''}
            </div>
            ${c.notes ? `<p class="text-xs text-muted mt-1" style="margin-bottom:0;">ملاحظات: ${escapeHtml(c.notes)}</p>` : ''}
          </div>
          <div class="text-xs tabular-nums" style="text-align:end;">
            <div class="text-muted">تاريخ أول قسط: <strong style="color:var(--foreground);">${escapeHtml(c.firstDate)}</strong></div>
            <div class="text-muted mt-1">تاريخ آخر قسط: <strong style="color:var(--primary);">${escapeHtml(s.lastDate)}</strong></div>
          </div>
        </div>

        <div class="detail-kpi-grid" style="padding-top:12px; border-top:1px solid var(--border);">
          <div class="storage-item"><span class="kpi-label">قيمة التكلفة</span><strong class="tabular-nums">${formatMoney(c.costPrice)}</strong></div>
          <div class="storage-item"><span class="kpi-label">قيمة البيع</span><strong class="tabular-nums">${formatMoney(c.salePrice)}</strong></div>
          <div class="storage-item"><span class="kpi-label">الربح الصافي</span><strong class="tabular-nums" style="color:${s.profit >= 0 ? 'var(--success)' : 'var(--error)'};">${formatMoney(s.profit)}</strong></div>
          <div class="storage-item"><span class="kpi-label">الدفعة المقدمة</span><strong class="tabular-nums">${formatMoney(c.downPayment || 0)}</strong></div>
          <div class="storage-item" style="background:color-mix(in srgb, var(--primary) 8%, transparent);"><span class="kpi-label">إجمالي المحصّل</span><strong class="tabular-nums" style="color:var(--primary);">${formatMoney(s.totalPaid)}</strong></div>
          <div class="storage-item" style="background:color-mix(in srgb, ${s.remaining > 0.009 ? 'var(--warning)' : 'var(--success)'} 10%, transparent);"><span class="kpi-label">المتبقي</span><strong class="tabular-nums">${formatMoney(s.remaining)}</strong></div>
        </div>

        <div>
          <div class="flex-between text-xs tabular-nums" style="margin-bottom:5px;">
            <span class="font-semibold">تقدم سداد الأقساط: ${s.paidCount} من ${s.totalCount}</span>
            <strong>${s.progressPct}%</strong>
          </div>
          <div class="progress-track" style="height:8px;"><div class="progress-fill" style="width:${s.progressPct}%; background:${s.remaining <= 0.009 ? 'var(--success)' : 'var(--primary)'};"></div></div>
        </div>
      </div>

      <div class="surface-card" style="overflow:hidden;">
        <div class="flex-between card-pad" style="border-bottom:1px solid var(--border);">
          <h3 style="margin:0; font-size:14px; font-weight:700;">جدول الأقساط (${s.totalCount} قسط شهري)</h3>
          <span class="no-print text-xs text-muted">ضع علامة صح للتسديد الكامل أو عدّل «المبلغ المسدد» للدفع الجزئي</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th class="center" style="width:54px;">تسديد</th>
                <th>#</th>
                <th>تاريخ الاستحقاق</th>
                <th>قيمة القسط</th>
                <th>المبلغ المسدد</th>
                <th>المتبقي</th>
                <th>تاريخ السداد</th>
                <th>الحالة</th>
                <th>ملاحظة</th>
              </tr>
            </thead>
            <tbody>
              ${c.installments.map(inst => {
                const st = getInstallmentStatus(inst, today);
                const rem = Math.max(0, round2(inst.amount - (inst.paidAmount || 0)));
                const isChecked = st.key === 'paid';
                const rowBg = isChecked ? 'background:color-mix(in srgb, var(--success) 5%, transparent);' : (st.key === 'overdue' || st.key === 'partial-overdue') ? 'background:color-mix(in srgb, var(--error) 4%, transparent);' : '';
                return `
                  <tr class="row-hover" style="${rowBg}">
                    <td class="center"><input type="checkbox" class="check-pay inst-toggle" data-cid="${escapeHtml(c.id)}" data-num="${inst.number}" ${isChecked ? 'checked' : ''} /></td>
                    <td class="font-semibold tabular-nums" style="white-space:nowrap;">القسط ${inst.number}</td>
                    <td class="tabular-nums" style="white-space:nowrap;">${escapeHtml(inst.dueDate)}</td>
                    <td class="font-semibold tabular-nums" style="white-space:nowrap;">${formatMoney(inst.amount)}</td>
                    <td><input type="number" step="any" min="0" max="${inst.amount}" value="${inst.paidAmount || 0}" data-cid="${escapeHtml(c.id)}" data-num="${inst.number}" class="inst-paid-input soft-input tabular-nums font-semibold" style="width:94px; padding:5px 8px; font-size:12px;" /></td>
                    <td class="tabular-nums font-semibold" style="white-space:nowrap; color:${rem > 0.009 ? 'var(--foreground)' : 'var(--success)'};">${formatMoney(rem)}</td>
                    <td><input type="date" value="${escapeHtml(inst.paidDate || '')}" data-cid="${escapeHtml(c.id)}" data-num="${inst.number}" class="inst-date-input soft-input tabular-nums" style="padding:5px 7px; font-size:12px;" /></td>
                    <td><span class="badge ${st.cls}">${st.label}</span></td>
                    <td style="min-width:130px;"><input type="text" value="${escapeHtml(inst.note || '')}" data-cid="${escapeHtml(c.id)}" data-num="${inst.number}" placeholder="ملاحظة..." class="inst-note-input soft-input w-full" style="padding:5px 8px; font-size:12px;" /></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ---------- Render: Due & Overdue ----------
  function renderDue() {
    const today = getTodayStr();
    const curMonth = today.slice(0, 7);
    const q = document.getElementById('due-search-input').value.trim().toLowerCase();

    const unpaidAll = [];
    let overdueCount = 0, overdueTotal = 0, thisMonthCount = 0, thisMonthTotal = 0, allUnpaidTotal = 0;

    state.contracts.forEach(c => {
      c.installments.forEach(inst => {
        const rem = round2(inst.amount - (inst.paidAmount || 0));
        if (rem <= 0.009) return;
        allUnpaidTotal = round2(allUnpaidTotal + rem);
        const isOverdue = inst.dueDate < today;
        const isThisMonth = inst.dueDate.slice(0, 7) === curMonth;
        if (isOverdue) { overdueCount++; overdueTotal = round2(overdueTotal + rem); }
        if (isThisMonth) { thisMonthCount++; thisMonthTotal = round2(thisMonthTotal + rem); }
        unpaidAll.push({ c, inst, rem, isOverdue, isThisMonth, st: getInstallmentStatus(inst, today) });
      });
    });

    unpaidAll.sort((a, b) => a.inst.dueDate.localeCompare(b.inst.dueDate));

    document.getElementById('due-summary').innerHTML = `
      <div class="surface-card card-pad">
        <span class="kpi-label">أقساط متأخرة</span>
        <span class="kpi-value tabular-nums" style="color:${overdueTotal > 0 ? 'var(--error)' : 'var(--success)'};">${formatMoney(overdueTotal)}</span>
        <span class="kpi-sub">${overdueCount} قسط</span>
      </div>
      <div class="surface-card card-pad">
        <span class="kpi-label">مستحق هذا الشهر</span>
        <span class="kpi-value tabular-nums" style="color:var(--warning);">${formatMoney(thisMonthTotal)}</span>
        <span class="kpi-sub">${thisMonthCount} قسط</span>
      </div>
      <div class="surface-card card-pad span-sm-1">
        <span class="kpi-label">إجمالي غير المسدد</span>
        <span class="kpi-value tabular-nums">${formatMoney(allUnpaidTotal)}</span>
        <span class="kpi-sub">${unpaidAll.length} قسط</span>
      </div>
    `;

    const rows = unpaidAll.filter(item => {
      if (dueFilter === 'overdue' && !item.isOverdue) return false;
      if (dueFilter === 'this-month' && !item.isThisMonth) return false;
      if (dueFilter === 'upcoming' && item.inst.dueDate < today) return false;
      if (q && !`${item.c.accountNumber} ${item.c.customerName} ${item.c.phone}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = document.getElementById('due-tbody');
    const empty = document.getElementById('due-empty');
    if (rows.length === 0) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    tbody.innerHTML = rows.map(({ c, inst, rem, st }) => `
      <tr class="row-hover">
        <td class="center"><input type="checkbox" class="check-pay due-toggle" data-cid="${escapeHtml(c.id)}" data-num="${inst.number}" /></td>
        <td><span class="badge badge-muted badge-sq tabular-nums">#${escapeHtml(c.accountNumber)}</span></td>
        <td><div class="font-semibold">${escapeHtml(c.customerName)}</div><div class="text-xs text-muted tabular-nums">${escapeHtml(c.phone)}</div></td>
        <td class="tabular-nums" style="white-space:nowrap;">القسط ${inst.number} / ${c.installments.length}</td>
        <td class="tabular-nums" style="white-space:nowrap;">${escapeHtml(inst.dueDate)}</td>
        <td class="tabular-nums" style="white-space:nowrap;">${formatMoney(inst.amount)}</td>
        <td class="font-bold tabular-nums" style="white-space:nowrap;">${formatMoney(rem)}</td>
        <td><span class="badge ${st.cls}">${st.label}</span></td>
        <td class="end"><button data-action="open" data-id="${escapeHtml(c.id)}" class="badge badge-primary badge-sq cursor-pointer" style="padding:5px 9px;">فتح</button></td>
      </tr>
    `).join('');
  }

  // ---------- Render: Reports & Storage Health ----------
  async function renderStorageHealth() {
    const grid = document.getElementById('storage-health-grid');
    if (!grid) return;
    const info = await QistDB.getStorageInfo();
    const persistBtn = document.getElementById('btn-request-persist');
    persistBtn.classList.toggle('hidden', info.persisted || info.mode !== 'indexeddb');

    const modeLabel = info.mode === 'indexeddb' ? 'IndexedDB (سريع وآمن)' : info.mode === 'localstorage' ? 'localStorage (احتياطي)' : 'ذاكرة مؤقتة';
    const modeColor = info.mode === 'indexeddb' ? 'var(--success)' : info.mode === 'localstorage' ? 'var(--warning)' : 'var(--error)';

    grid.innerHTML = `
      <div class="storage-item">
        <span class="kpi-label">محرك التخزين</span>
        <strong class="text-sm" style="color:${modeColor};">${modeLabel}</strong>
      </div>
      <div class="storage-item">
        <span class="kpi-label">حماية الحذف التلقائي (Persistent)</span>
        <strong class="text-sm" style="color:${info.persisted ? 'var(--success)' : 'var(--warning)'};">${info.persisted ? 'مفعّلة (تخزين دائم)' : 'قياسية (انقر للتفعيل)'}</strong>
      </div>
      <div class="storage-item">
        <span class="kpi-label">المساحة المستخدمة / المتاحة</span>
        <strong class="text-sm tabular-nums">${formatBytes(info.usageBytes)} / ${formatBytes(info.quotaBytes)}</strong>
      </div>
      <div class="storage-item">
        <span class="kpi-label">آخر حفظ محلي</span>
        <strong class="text-sm tabular-nums">${formatDateTime(info.lastSavedAt)}</strong>
      </div>
    `;
  }

  function renderReports() {
    let totalSales = 0, totalCost = 0, totalDown = 0, totalCollectedInst = 0;
    const monthlyMap = new Map();

    state.contracts.forEach(c => {
      totalSales = round2(totalSales + c.salePrice);
      totalCost = round2(totalCost + c.costPrice);
      totalDown = round2(totalDown + (c.downPayment || 0));
      c.installments.forEach(inst => {
        const m = inst.dueDate.slice(0, 7);
        if (!monthlyMap.has(m)) monthlyMap.set(m, { due: 0, paid: 0 });
        const entry = monthlyMap.get(m);
        entry.due = round2(entry.due + inst.amount);
        const p = Math.min(inst.amount, round2(inst.paidAmount || 0));
        entry.paid = round2(entry.paid + p);
        totalCollectedInst = round2(totalCollectedInst + p);
      });
    });

    const totalProfit = round2(totalSales - totalCost);
    const totalCollected = round2(totalDown + totalCollectedInst);
    const collectedPct = totalSales > 0 ? Math.round((totalCollected / totalSales) * 100) : 0;

    document.getElementById('reports-kpis').innerHTML = `
      <div class="surface-card card-pad"><span class="kpi-label">إجمالي رأس المال (التكلفة)</span><span class="kpi-value tabular-nums">${formatMoney(totalCost)}</span></div>
      <div class="surface-card card-pad"><span class="kpi-label">إجمالي قيمة المبيعات</span><span class="kpi-value tabular-nums">${formatMoney(totalSales)}</span></div>
      <div class="surface-card card-pad"><span class="kpi-label">صافي الأرباح المتوقعة</span><span class="kpi-value tabular-nums" style="color:${totalProfit >= 0 ? 'var(--success)' : 'var(--error)'};">${formatMoney(totalProfit)}</span></div>
      <div class="surface-card card-pad"><span class="kpi-label">نسبة التحصيل الكلية</span><span class="kpi-value tabular-nums" style="color:var(--primary);">${collectedPct}%</span><span class="kpi-sub tabular-nums">${formatMoney(totalCollected)} من ${formatMoney(totalSales)}</span></div>
    `;

    const months = Array.from(monthlyMap.keys()).sort().slice(-12);
    const chartContainer = document.getElementById('cashflow-chart');
    if (months.length === 0) {
      chartContainer.innerHTML = '<p class="text-xs text-muted text-center" style="padding:24px;">لا توجد بيانات أقساط لعرض الرسم البياني.</p>';
    } else {
      const maxVal = Math.max(100, ...months.map(m => monthlyMap.get(m).due));
      const colW = 68, chartH = 180, padTop = 16, padBottom = 32, padSide = 16;
      const svgW = Math.max(520, months.length * colW + padSide * 2);
      const svgH = chartH + padTop + padBottom;

      const bars = months.map((m, i) => {
        const data = monthlyMap.get(m);
        const xCenter = padSide + i * colW + colW / 2;
        const dueH = Math.max(2, (data.due / maxVal) * chartH);
        const paidH = Math.max(data.paid > 0 ? 2 : 0, (data.paid / maxVal) * chartH);
        const barW = 16;
        return `
          <g>
            <title>${m} — المستحق: ${formatMoney(data.due)} | المحصّل: ${formatMoney(data.paid)}</title>
            <rect x="${xCenter - barW - 2}" y="${padTop + chartH - dueH}" width="${barW}" height="${dueH}" rx="4" style="fill:var(--primary); opacity:0.85;"></rect>
            <rect x="${xCenter + 2}" y="${padTop + chartH - paidH}" width="${barW}" height="${paidH}" rx="4" style="fill:var(--success);"></rect>
            <text x="${xCenter}" y="${padTop + chartH + 18}" text-anchor="middle" font-size="12" style="fill:var(--muted-foreground);">${m.slice(2)}</text>
          </g>
        `;
      }).join('');

      const gridLines = [0, 0.25, 0.5, 0.75, 1].map(f => {
        const y = padTop + chartH - f * chartH;
        return `<line x1="${padSide}" x2="${svgW - padSide}" y1="${y}" y2="${y}" stroke-dasharray="${f === 0 ? '0' : '3 3'}" style="stroke:var(--border);" stroke-width="1"></line>`;
      }).join('');

      chartContainer.innerHTML = `
        <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%; min-width:${Math.min(svgW, 520)}px; height:auto;">
          ${gridLines}${bars}
        </svg>
        <div class="flex-row mt-2 text-xs text-muted">
          ${months.map(m => {
            const d = monthlyMap.get(m);
            return `<span class="badge badge-muted badge-sq tabular-nums" dir="ltr">${m}: ${formatNum(d.paid)} / ${formatNum(d.due)}</span>`;
          }).join('')}
        </div>
      `;
    }

    renderStorageHealth();
  }

  function renderAll() {
    syncHeaderSettings();
    updateNavCounts();
    if (activeContractId) renderDetail();
    else if (activeTab === 'customers') renderCustomers();
    else if (activeTab === 'due') renderDue();
    else if (activeTab === 'reports') renderReports();
  }

  // ---------- Contract Modal ----------
  function updateLiveCalc() {
    const cost = parseFloat(document.getElementById('f-cost').value) || 0;
    const sale = parseFloat(document.getElementById('f-sale').value) || 0;
    const down = parseFloat(document.getElementById('f-down').value) || 0;
    const count = Math.max(1, parseInt(document.getElementById('f-count').value, 10) || 1);
    const firstDate = document.getElementById('f-first-date').value || getTodayStr();

    const profit = round2(sale - cost);
    const marginPct = cost > 0 ? round2((profit / cost) * 100) : null;
    const financed = Math.max(0, round2(sale - down));
    const schedule = buildSchedule(sale, down, count, firstDate);
    const firstAmt = schedule.length ? schedule[0].amount : 0;
    const lastAmt = schedule.length ? schedule[schedule.length - 1].amount : 0;
    const lastDate = schedule.length ? schedule[schedule.length - 1].dueDate : firstDate;

    const profitEl = document.getElementById('calc-profit');
    profitEl.textContent = formatMoney(profit) + (marginPct !== null ? ` (${marginPct}%)` : '');
    profitEl.style.color = profit >= 0 ? 'var(--success)' : 'var(--error)';
    document.getElementById('calc-financed').textContent = formatMoney(financed);
    document.getElementById('calc-monthly').textContent = formatMoney(firstAmt);
    document.getElementById('calc-last-date').textContent = lastDate;

    const noteEl = document.getElementById('calc-rounding-note');
    if (Math.abs(lastAmt - firstAmt) > 0.009) {
      noteEl.textContent = `ملاحظة تقريب: القسط الأخير سيكون ${formatMoney(lastAmt)} ليطابق الإجمالي بدقة.`;
      noteEl.classList.remove('hidden');
    } else noteEl.classList.add('hidden');

    document.getElementById('calc-preview-table').innerHTML = `
      <table class="data-table" style="font-size:12px;">
        <thead><tr><th>القسط</th><th>التاريخ</th><th>القيمة</th></tr></thead>
        <tbody class="tabular-nums">
          ${schedule.map(i => `<tr><td>القسط ${i.number}</td><td>${i.dueDate}</td><td class="font-semibold">${formatMoney(i.amount)}</td></tr>`).join('')}
        </tbody>
      </table>
    `;
  }

  function openContractModal(editId = null) {
    document.getElementById('contract-form').reset();
    document.getElementById('form-error').classList.add('hidden');

    if (editId) {
      const c = state.contracts.find(x => x.id === editId);
      if (!c) return;
      document.getElementById('modal-contract-title').textContent = 'تعديل العقد';
      document.getElementById('btn-submit-contract').textContent = 'حفظ التعديلات';
      document.getElementById('f-id').value = c.id;
      document.getElementById('f-account').value = c.accountNumber;
      document.getElementById('f-name').value = c.customerName;
      document.getElementById('f-phone').value = c.phone;
      document.getElementById('f-item').value = c.itemName;
      document.getElementById('f-cost').value = c.costPrice;
      document.getElementById('f-sale').value = c.salePrice;
      document.getElementById('f-down').value = c.downPayment || 0;
      document.getElementById('f-count').value = c.installmentCount;
      document.getElementById('f-first-date').value = c.firstDate;
      document.getElementById('f-address').value = c.address || '';
      document.getElementById('f-notes').value = c.notes || '';
      document.getElementById('edit-preserve-wrap').classList.remove('hidden');
      document.getElementById('edit-preserve-wrap').style.display = 'flex';
      document.getElementById('f-preserve-paid').checked = true;
    } else {
      document.getElementById('modal-contract-title').textContent = 'إضافة عقد تقسيط جديد';
      document.getElementById('btn-submit-contract').textContent = 'حفظ وإنشاء جدول الأقساط';
      document.getElementById('f-id').value = '';
      document.getElementById('f-account').value = String(state.nextAccNum || 1001);
      document.getElementById('f-down').value = '0';
      document.getElementById('f-count').value = '6';
      document.getElementById('f-first-date').value = getTodayStr();
      document.getElementById('edit-preserve-wrap').classList.add('hidden');
    }

    updateLiveCalc();
    document.getElementById('modal-contract').classList.remove('hidden');
    setTimeout(() => document.getElementById('f-name').focus(), 50);
  }

  function closeContractModal() {
    document.getElementById('modal-contract').classList.add('hidden');
  }

  async function handleContractSubmit(e) {
    e.preventDefault();
    const errEl = document.getElementById('form-error');
    errEl.classList.add('hidden');

    const id = document.getElementById('f-id').value.trim();
    const accountNumber = document.getElementById('f-account').value.trim();
    const customerName = document.getElementById('f-name').value.trim();
    const phone = document.getElementById('f-phone').value.trim();
    const itemName = document.getElementById('f-item').value.trim();
    const costPrice = parseFloat(document.getElementById('f-cost').value);
    const salePrice = parseFloat(document.getElementById('f-sale').value);
    const downPayment = parseFloat(document.getElementById('f-down').value) || 0;
    const installmentCount = parseInt(document.getElementById('f-count').value, 10);
    const firstDate = document.getElementById('f-first-date').value;
    const address = document.getElementById('f-address').value.trim();
    const notes = document.getElementById('f-notes').value.trim();

    if (!accountNumber || !customerName || !phone || !itemName || !firstDate) {
      errEl.textContent = 'يرجى تعبئة جميع الحقول المطلوبة (*).'; errEl.classList.remove('hidden'); return;
    }
    if (isNaN(costPrice) || costPrice < 0 || isNaN(salePrice) || salePrice < 0) {
      errEl.textContent = 'يرجى إدخال قيم صحيحة للتكلفة وسعر البيع.'; errEl.classList.remove('hidden'); return;
    }
    if (downPayment < 0 || downPayment > salePrice) {
      errEl.textContent = 'الدفعة المقدمة يجب أن تكون بين 0 وقيمة البيع.'; errEl.classList.remove('hidden'); return;
    }
    if (isNaN(installmentCount) || installmentCount < 1 || installmentCount > 120) {
      errEl.textContent = 'عدد الأقساط يجب أن يكون بين 1 و 120 شهراً.'; errEl.classList.remove('hidden'); return;
    }

    const dup = state.contracts.find(c => c.accountNumber === accountNumber && c.id !== id);
    if (dup) {
      errEl.textContent = `رقم الحساب #${accountNumber} مستخدم مسبقاً للزبون (${dup.customerName}).`;
      errEl.classList.remove('hidden'); return;
    }

    if (id) {
      const idx = state.contracts.findIndex(c => c.id === id);
      if (idx === -1) return;
      const prev = state.contracts[idx];
      const preserve = document.getElementById('f-preserve-paid').checked;
      const installments = buildSchedule(salePrice, downPayment, installmentCount, firstDate, preserve ? prev.installments : null);
      const updated = {
        ...prev, accountNumber, customerName, phone, itemName,
        costPrice: round2(costPrice), salePrice: round2(salePrice), downPayment: round2(downPayment),
        installmentCount, firstDate, lastDate: installments[installments.length - 1].dueDate,
        address, notes, installments
      };
      state.contracts[idx] = updated;
      await QistDB.putContract(updated);
      closeContractModal();
      showToast('تم تحديث بيانات العقد في IndexedDB.');
      renderAll();
    } else {
      const installments = buildSchedule(salePrice, downPayment, installmentCount, firstDate);
      const newContract = {
        id: uid(), sortOrder: Date.now(), accountNumber, customerName, phone, itemName,
        costPrice: round2(costPrice), salePrice: round2(salePrice), downPayment: round2(downPayment),
        installmentCount, firstDate, lastDate: installments[installments.length - 1].dueDate,
        address, notes, createdAt: getTodayStr(), installments
      };
      state.contracts.unshift(newContract);
      const numericAcc = parseInt(accountNumber, 10);
      state.nextAccNum = (!isNaN(numericAcc) && numericAcc >= (state.nextAccNum || 1001)) ? numericAcc + 1 : (state.nextAccNum || 1001) + 1;
      await QistDB.putContract(newContract);
      await QistDB.saveMeta({ nextAccNum: state.nextAccNum });
      closeContractModal();
      showToast(`تم حفظ عقد #${accountNumber} وإنشاء جدول الأقساط.`);
      openContractDetail(newContract.id);
    }
  }

  // ---------- Payment Actions ----------
  async function toggleInstallmentPaid(cid, num, checked) {
    const c = state.contracts.find(x => x.id === cid);
    if (!c) return;
    const inst = c.installments.find(i => i.number === num);
    if (!inst) return;
    if (checked) {
      inst.paid = true; inst.paidAmount = round2(inst.amount); inst.paidDate = inst.paidDate || getTodayStr();
      showToast(`تم تسجيل تسديد القسط ${num} (${c.customerName}).`);
    } else {
      inst.paid = false; inst.paidAmount = 0; inst.paidDate = '';
      showToast(`تم إلغاء تسديد القسط ${num}.`, 'warning');
    }
    await QistDB.putContract(c);
    renderAll();
  }

  async function updateInstallmentField(cid, num, field, value) {
    const c = state.contracts.find(x => x.id === cid);
    if (!c) return;
    const inst = c.installments.find(i => i.number === num);
    if (!inst) return;

    if (field === 'paidAmount') {
      let amt = round2(parseFloat(value) || 0);
      if (amt < 0) amt = 0;
      if (amt > inst.amount) amt = round2(inst.amount);
      inst.paidAmount = amt;
      inst.paid = amt >= inst.amount - 0.009;
      if (amt > 0 && !inst.paidDate) inst.paidDate = getTodayStr();
      if (amt === 0) inst.paidDate = '';
      await QistDB.putContract(c);
      renderDetail();
      updateNavCounts();
      showToast(inst.paid ? `تم تسديد القسط ${num} بالكامل.` : amt > 0 ? `تم تسجيل سداد جزئي (${formatMoney(amt)}).` : `تم تصفير سداد القسط ${num}.`);
    } else if (field === 'paidDate') {
      inst.paidDate = value;
      await QistDB.putContract(c);
    } else if (field === 'note') {
      inst.note = value;
      await QistDB.putContract(c);
    }
  }

  function openBulkPayModal() {
    const c = state.contracts.find(x => x.id === activeContractId);
    if (!c) return;
    const s = computeContractStats(c, getTodayStr());
    if (s.remaining <= 0.009) { showToast('هذا العقد مسدد بالكامل بالفعل.'); return; }
    document.getElementById('bulk-pay-desc').textContent = `سيتم توزيع المبلغ تلقائياً على أقدم الأقساط غير المسددة للزبون (${c.customerName}). المتبقي: ${formatMoney(s.remaining)}.`;
    document.getElementById('bulk-amount').value = s.nextDue ? round2(s.nextDue.amount - (s.nextDue.paidAmount || 0)) : s.remaining;
    document.getElementById('bulk-amount').max = s.remaining;
    document.getElementById('bulk-date').value = getTodayStr();
    document.getElementById('bulk-note').value = '';
    document.getElementById('modal-bulk-pay').classList.remove('hidden');
  }

  async function handleBulkPaySubmit(e) {
    e.preventDefault();
    const c = state.contracts.find(x => x.id === activeContractId);
    if (!c) return;
    let amountLeft = round2(parseFloat(document.getElementById('bulk-amount').value) || 0);
    const payDate = document.getElementById('bulk-date').value || getTodayStr();
    const note = document.getElementById('bulk-note').value.trim();
    if (amountLeft <= 0) return;

    const applied = amountLeft;
    for (const inst of c.installments) {
      if (amountLeft <= 0.009) break;
      const rem = round2(inst.amount - (inst.paidAmount || 0));
      if (rem <= 0.009) continue;
      const take = Math.min(rem, amountLeft);
      inst.paidAmount = round2((inst.paidAmount || 0) + take);
      inst.paid = inst.paidAmount >= inst.amount - 0.009;
      inst.paidDate = payDate;
      if (note) inst.note = inst.note ? `${inst.note} | ${note}` : note;
      amountLeft = round2(amountLeft - take);
    }

    await QistDB.putContract(c);
    document.getElementById('modal-bulk-pay').classList.add('hidden');
    showToast(`تم تسجيل وتوزيع دفعة بقيمة ${formatMoney(applied)}.`);
    renderAll();
  }

  function deleteContract(id) {
    const c = state.contracts.find(x => x.id === id);
    if (!c) return;
    openConfirm(
      'حذف العقد',
      `هل أنت متأكد من حذف عقد الزبون "${c.customerName}" (حساب #${c.accountNumber}) وجميع أقساطه؟`,
      async () => {
        state.contracts = state.contracts.filter(x => x.id !== id);
        await QistDB.deleteContract(id);
        showToast('تم حذف العقد.', 'warning');
        if (activeContractId === id) switchTab('customers');
        else renderAll();
      },
      'نعم، احذف'
    );
  }

  // ---------- Backup / Export ----------
  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportJSON() {
    downloadFile(JSON.stringify(state, null, 2), `qist-backup-${getTodayStr()}.json`, 'application/json;charset=utf-8');
    showToast('تم تصدير النسخة الاحتياطية (JSON).');
  }

  function exportCSV() {
    const today = getTodayStr();
    const headers = ['رقم الحساب', 'اسم الزبون', 'الهاتف', 'السلعة', 'التكلفة', 'البيع', 'الربح', 'الدفعة المقدمة', 'عدد الأقساط', 'تاريخ أول قسط', 'تاريخ آخر قسط', 'المحصّل', 'المتبقي', 'الحالة'];
    const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = state.contracts.map(c => {
      const s = computeContractStats(c, today);
      return [c.accountNumber, c.customerName, c.phone, c.itemName, c.costPrice, c.salePrice, s.profit, c.downPayment || 0, c.installmentCount, c.firstDate, s.lastDate, s.totalPaid, s.remaining, s.status.label].map(esc).join(',');
    });
    downloadFile('\uFEFF' + [headers.map(esc).join(','), ...rows].join('\r\n'), `qist-customers-${today}.csv`, 'text/csv;charset=utf-8');
    showToast('تم تصدير كشف الزبائن (CSV).');
  }

  function importJSONFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !Array.isArray(parsed.contracts)) throw new Error('Invalid');
        openConfirm(
          'استيراد نسخة احتياطية',
          `سيتم استبدال البيانات الحالية بـ ${parsed.contracts.length} عقد وحفظها في IndexedDB. هل تريد المتابعة؟`,
          async () => {
            await QistDB.replaceAllData(parsed);
            await QistDB.saveMeta({ initialized: true });
            state = {
              shopName: parsed.shopName || 'دفتر الأقساط',
              currency: parsed.currency || 'د.ل',
              nextAccNum: parsed.nextAccNum || 1001,
              contracts: await QistDB.getAllContracts()
            };
            activeContractId = null;
            switchTab('customers');
            showToast('تم استيراد النسخة الاحتياطية بنجاح.');
          },
          'استيراد'
        );
      } catch (e) {
        showToast('ملف النسخة الاحتياطية غير صالح.', 'error');
      }
    };
    reader.readAsText(file);
  }

  // ---------- Wire Events ----------
  function bindEvents() {
    document.getElementById('btn-new-contract').addEventListener('click', () => openContractModal(null));
    document.getElementById('btn-empty-new').addEventListener('click', () => openContractModal(null));
    document.getElementById('currency-select').addEventListener('change', async (e) => {
      state.currency = e.target.value;
      await QistDB.saveMeta({ currency: state.currency });
      renderAll();
    });

    document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

    document.getElementById('search-input').addEventListener('input', () => renderCustomers());
    document.getElementById('btn-clear-search').addEventListener('click', () => {
      document.getElementById('search-input').value = '';
      renderCustomers();
    });
    document.getElementById('status-filters').addEventListener('click', (e) => {
      const pill = e.target.closest('.status-pill');
      if (!pill) return;
      statusFilter = pill.dataset.status;
      document.querySelectorAll('.status-pill').forEach(p => {
        p.classList.toggle('badge-primary', p.dataset.status === statusFilter);
        p.classList.toggle('badge-muted', p.dataset.status !== statusFilter);
      });
      renderCustomers();
    });

    const handleListClick = (e) => {
      const btn = e.target.closest('[data-action]');
      if (btn) {
        e.stopPropagation();
        if (btn.dataset.action === 'open') openContractDetail(btn.dataset.id);
        else if (btn.dataset.action === 'edit') openContractModal(btn.dataset.id);
        else if (btn.dataset.action === 'delete') deleteContract(btn.dataset.id);
        return;
      }
      if (e.target.closest('[data-stop-prop]')) return;
      const row = e.target.closest('[data-open-id]');
      if (row) openContractDetail(row.dataset.openId);
    };
    document.getElementById('contracts-tbody').addEventListener('click', handleListClick);
    document.getElementById('contracts-cards').addEventListener('click', handleListClick);

    document.getElementById('btn-back-list').addEventListener('click', () => switchTab(activeTab));
    document.getElementById('btn-detail-edit').addEventListener('click', () => openContractModal(activeContractId));
    document.getElementById('btn-detail-delete').addEventListener('click', () => deleteContract(activeContractId));
    document.getElementById('btn-detail-print').addEventListener('click', () => window.print());
    document.getElementById('btn-detail-bulk-pay').addEventListener('click', openBulkPayModal);

    document.getElementById('detail-content').addEventListener('change', (e) => {
      if (e.target.classList.contains('inst-toggle')) toggleInstallmentPaid(e.target.dataset.cid, parseInt(e.target.dataset.num, 10), e.target.checked);
      else if (e.target.classList.contains('inst-paid-input')) updateInstallmentField(e.target.dataset.cid, parseInt(e.target.dataset.num, 10), 'paidAmount', e.target.value);
      else if (e.target.classList.contains('inst-date-input')) updateInstallmentField(e.target.dataset.cid, parseInt(e.target.dataset.num, 10), 'paidDate', e.target.value);
      else if (e.target.classList.contains('inst-note-input')) updateInstallmentField(e.target.dataset.cid, parseInt(e.target.dataset.num, 10), 'note', e.target.value);
    });

    document.getElementById('due-filters').addEventListener('click', (e) => {
      const pill = e.target.closest('.due-pill');
      if (!pill) return;
      dueFilter = pill.dataset.due;
      document.querySelectorAll('.due-pill').forEach(p => {
        p.classList.toggle('badge-primary', p.dataset.due === dueFilter);
        p.classList.toggle('badge-muted', p.dataset.due !== dueFilter);
      });
      renderDue();
    });
    document.getElementById('due-search-input').addEventListener('input', () => renderDue());
    document.getElementById('due-tbody').addEventListener('change', (e) => {
      if (e.target.classList.contains('due-toggle')) toggleInstallmentPaid(e.target.dataset.cid, parseInt(e.target.dataset.num, 10), e.target.checked);
    });
    document.getElementById('due-tbody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="open"]');
      if (btn) openContractDetail(btn.dataset.id);
    });

    document.getElementById('btn-close-contract-modal').addEventListener('click', closeContractModal);
    document.getElementById('btn-cancel-contract').addEventListener('click', closeContractModal);
    document.getElementById('contract-form').addEventListener('submit', handleContractSubmit);
    ['f-cost', 'f-sale', 'f-down', 'f-count', 'f-first-date'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateLiveCalc);
      document.getElementById(id).addEventListener('change', updateLiveCalc);
    });
    document.getElementById('quick-installments').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-n]');
      if (!btn) return;
      document.getElementById('f-count').value = btn.dataset.n;
      updateLiveCalc();
    });

    document.getElementById('btn-close-bulk-pay').addEventListener('click', () => document.getElementById('modal-bulk-pay').classList.add('hidden'));
    document.getElementById('btn-cancel-bulk-pay').addEventListener('click', () => document.getElementById('modal-bulk-pay').classList.add('hidden'));
    document.getElementById('bulk-pay-form').addEventListener('submit', handleBulkPaySubmit);

    document.getElementById('btn-close-install-modal').addEventListener('click', () => document.getElementById('modal-install').classList.add('hidden'));
    document.getElementById('btn-ok-install-modal').addEventListener('click', () => document.getElementById('modal-install').classList.add('hidden'));
    document.getElementById('btn-open-install-guide').addEventListener('click', () => document.getElementById('modal-install').classList.remove('hidden'));

    document.getElementById('btn-confirm-cancel').addEventListener('click', closeConfirm);
    document.getElementById('btn-confirm-ok').addEventListener('click', async () => {
      const cb = confirmCallback;
      closeConfirm();
      if (typeof cb === 'function') await cb();
    });

    document.getElementById('btn-save-settings').addEventListener('click', async () => {
      state.shopName = document.getElementById('setting-shop-name').value.trim() || 'دفتر الأقساط';
      state.currency = document.getElementById('setting-currency').value.trim() || 'د.ل';
      await QistDB.saveMeta({ shopName: state.shopName, currency: state.currency });
      renderAll();
      showToast('تم حفظ إعدادات المحل.');
    });

    document.getElementById('btn-request-persist').addEventListener('click', async () => {
      const granted = await QistDB.requestPersistentStorage();
      await renderStorageHealth();
      showToast(granted ? 'تم تفعيل التخزين الدائم بنجاح!' : 'المتصفح لم يمنح الصلاحية الدائمة تلقائياً — يُنصح بتثبيت التطبيق كـ PWA.', granted ? 'success' : 'warning');
    });

    document.getElementById('btn-export-json').addEventListener('click', exportJSON);
    document.getElementById('btn-export-csv').addEventListener('click', exportCSV);
    document.getElementById('input-import-json').addEventListener('change', (e) => { importJSONFile(e.target.files[0]); e.target.value = ''; });
    document.getElementById('btn-reset-demo').addEventListener('click', () => {
      openConfirm('استعادة البيانات التجريبية', 'سيتم استبدال جميع البيانات الحالية ببيانات تجريبية. هل تريد المتابعة؟', async () => {
        const demo = createDemoState();
        await QistDB.replaceAllData(demo);
        await QistDB.saveMeta({ initialized: true });
        state = { ...demo, contracts: await QistDB.getAllContracts() };
        activeContractId = null;
        switchTab('customers');
        showToast('تم تحميل البيانات التجريبية.');
      }, 'استعادة');
    });
    document.getElementById('btn-clear-all').addEventListener('click', () => {
      openConfirm('مسح جميع البيانات', 'تحذير: سيتم حذف جميع العقود والأقساط نهائياً من قاعدة البيانات المحلية.', async () => {
        state.contracts = [];
        state.nextAccNum = 1001;
        await QistDB.replaceAllData(state);
        await QistDB.saveMeta({ initialized: true });
        activeContractId = null;
        switchTab('customers');
        showToast('تم مسح جميع العقود.', 'warning');
      }, 'مسح الكل');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeContractModal(); closeConfirm();
        document.getElementById('modal-bulk-pay').classList.add('hidden');
        document.getElementById('modal-install').classList.add('hidden');
      }
    });
    ['modal-contract', 'modal-bulk-pay', 'modal-install', 'modal-confirm'].forEach(id => {
      const el = document.getElementById(id);
      el.addEventListener('click', (e) => { if (e.target === el) el.classList.add('hidden'); });
    });
  }

  // ---------- Bootstrap ----------
  async function bootstrap() {
    bindEvents();
    setupPWA();

    const dbRes = await QistDB.init();
    updateDBStatusBadge(dbRes.mode);

    const mig = await QistDB.migrateFromLocalStorageIfNeeded();
    if (mig.migrated) {
      showToast(`تم نقل ${mig.count} عقد تلقائياً إلى قاعدة بيانات IndexedDB الجديدة!`);
    }

    const meta = await QistDB.getMetaMap();
    const contracts = await QistDB.getAllContracts();

    if (!meta.initialized && contracts.length === 0) {
      const demo = createDemoState();
      await QistDB.replaceAllData(demo);
      await QistDB.saveMeta({ initialized: true });
      state = { ...demo, contracts: await QistDB.getAllContracts() };
    } else {
      state = {
        shopName: meta.shopName || 'دفتر الأقساط',
        currency: meta.currency || 'د.ل',
        nextAccNum: meta.nextAccNum || 1001,
        contracts
      };
    }

    // Request persistent storage silently when running installed or in IndexedDB mode
    if (dbRes.mode === 'indexeddb' && isRunningStandalone()) {
      QistDB.requestPersistentStorage().catch(() => {});
    }

    renderAll();

    // Handle PWA shortcut URL params (?action=new or ?tab=due)
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'due') switchTab('due');
    else if (params.get('tab') === 'reports') switchTab('reports');
    if (params.get('action') === 'new') openContractModal(null);
  }

  bootstrap();
})();
