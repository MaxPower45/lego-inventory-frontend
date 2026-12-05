import React, { useState, useEffect, useRef } from 'react';
import './App.css';

const API_BASE = "https://lego-inventory-backend.onrender.com";

const CACHE_KEYS = {
  sets: 'lego_tracker_cache_sets_v1',
  minifigs: 'lego_tracker_cache_minifigs_v1',
  wishlist: 'lego_tracker_cache_wishlist_v1',
  sales: 'lego_tracker_cache_sales_v1',
  lastUpdated: 'lego_tracker_cache_updated_v1',
  offlineQueue: 'lego_tracker_offline_queue_v1'
};

const readCache = (key, fallback = []) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    console.warn("Local cache read error:", err);
    return fallback;
  }
};

const writeCache = (key, data) => {
  try {
    localStorage.setItem(key, JSON.stringify(data));
    localStorage.setItem(CACHE_KEYS.lastUpdated, new Date().toLocaleString());
  } catch (err) {
    console.warn("Local cache write error:", err);
  }
};

const readQueue = () => readCache(CACHE_KEYS.offlineQueue, []);

const writeQueue = (queue) => {
  try {
    localStorage.setItem(CACHE_KEYS.offlineQueue, JSON.stringify(queue));
  } catch (err) {
    console.warn("Offline queue write error:", err);
  }
};

const decodeHtml = (str) => {
  if (!str) return '';
  const txt = document.createElement('textarea');
  txt.innerHTML = String(str);
  return txt.value;
};

const formatImageUrl = (url, itemNumber, isMinifig = false) => {
  if (itemNumber && itemNumber !== 'N/A' && itemNumber !== 'Unknown') {
    if (isMinifig) {
      return `https://images.brickset.com/minifigs/large/${itemNumber}.jpg`;
    }
    const cleanNum = itemNumber.split('-')[0].trim();
    return `https://images.brickset.com/sets/images/${cleanNum}-1.jpg`;
  }
  if (url && url.startsWith('//')) return `https:${url}`;
  if (url && url.startsWith('http://')) return url.replace('http://', 'https://');
  return url;
};

const getBrickLinkCatalogUrl = (itemNumber, isMinifig = false) => {
  const clean = String(itemNumber || '').trim();
  if (!clean) return 'https://www.bricklink.com';
  if (isMinifig) {
    return `https://www.bricklink.com/v2/catalog/catalogitem.page?M=${encodeURIComponent(clean)}`;
  }
  const formatted = clean.includes('-') ? clean : `${clean}-1`;
  return `https://www.bricklink.com/v2/catalog/catalogitem.page?S=${encodeURIComponent(formatted)}`;
};

const getBrickLinkPartOutUrl = (itemNumber, condition = 'New') => {
  const clean = String(itemNumber || '').trim();
  if (!clean) return 'https://www.bricklink.com/catalogPOV.asp';
  const [baseNo, seqRaw] = clean.split('-');
  const seq = seqRaw || '1';
  const condCode = String(condition || '').toLowerCase() === 'used' ? 'U' : 'N';
  return `https://www.bricklink.com/catalogPOV.asp?itemType=S&itemNo=${encodeURIComponent(baseNo.trim())}&itemSeq=${encodeURIComponent(seq.trim())}&itemQty=1&breakType=M&itemCondition=${condCode}`;
};

// Extract & pack [Box: Yes] / [Box: No] tag inside item_notes so zero backend schema changes are required
const parseSetBoxInfo = (setItem) => {
  const rawNotes = String(setItem?.item_notes || '');
  const match = rawNotes.match(/\[Box:\s*(Yes|No)\]/i);
  const cleanNotes = rawNotes.replace(/\s*\[Box:\s*(Yes|No)\]\s*/gi, ' ').trim();
  if (match) {
    const val = match[1].toLowerCase() === 'yes' ? 'Yes' : 'No';
    return { hasBox: val, cleanNotes };
  }
  if (setItem?.has_box === 'Yes' || setItem?.has_box === 'No') {
    return { hasBox: setItem.has_box, cleanNotes };
  }
  return { hasBox: '', cleanNotes };
};

const buildNotesWithBox = (cleanNotes, hasBox) => {
  const base = String(cleanNotes || '').replace(/\s*\[Box:\s*(Yes|No)\]\s*/gi, ' ').trim();
  if (hasBox === 'Yes' || hasBox === 'No') {
    return base ? `${base} [Box: ${hasBox}]` : `[Box: ${hasBox}]`;
  }
  return base;
};

const getDateAddedRank = (item) => {
  if (item.created_at) {
    const ts = Date.parse(item.created_at);
    if (!Number.isNaN(ts)) return ts;
  }
  const id = Number(item.id) || 0;
  if (id < 0) {
    return 1e12 + Math.abs(id);
  }
  return id;
};

const exportToCSV = (data, filename = 'lego_inventory.csv') => {
  if (!data || !data.length) {
    alert("No data available to export.");
    return;
  }
  const isSetsExport = filename.startsWith('sets');
  const normalizedData = isSetsExport
    ? data.map(row => {
        const { hasBox, cleanNotes } = parseSetBoxInfo(row);
        return {
          ...row,
          year_released: row.year_released > 0 ? row.year_released : '',
          has_box: hasBox || (row.condition === 'New' ? 'Yes' : ''),
          item_notes: cleanNotes
        };
      })
    : data;

  const headers = Object.keys(normalizedData[0]).filter(k => !k.startsWith('_'));
  const csvRows = [
    headers.join(','),
    ...normalizedData.map(row => 
      headers.map(field => {
        const value = row[field] === null || row[field] === undefined ? '' : row[field];
        return `"${String(value).replace(/"/g, '""')}"`;
      }).join(',')
    )
  ];
  
  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.setAttribute('href', url);
  a.setAttribute('download', filename);
  a.click();
  window.URL.revokeObjectURL(url);
};

// Robust RFC-4180 CSV parser supporting quoted commas & newlines
const parseCSVText = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const nonEmptyRows = rows.filter(r => r.some(cell => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) return [];

  const rawHeaders = nonEmptyRows[0].map(h => h.replace(/^\uFEFF/, '').trim().toLowerCase());
  return nonEmptyRows.slice(1).map(cells => {
    const obj = {};
    rawHeaders.forEach((h, idx) => {
      if (h) obj[h] = (cells[idx] || '').trim();
    });
    return obj;
  });
};

const pickCol = (row, aliases, fallback = '') => {
  for (const key of aliases) {
    if (row[key] !== undefined && row[key] !== '') return row[key];
  }
  return fallback;
};

const parseMoney = (val) => {
  if (!val) return 0;
  const cleaned = String(val).replace(/[^0-9.-]/g, '');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
};

const parseReleaseYear = (val) => {
  if (!val) return null;
  const num = parseInt(String(val).replace(/[^0-9]/g, ''), 10);
  return num >= 1949 && num <= 2100 ? num : null;
};

const normalizeCondition = (val) => {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'u' || v === 'used') return 'Used';
  return 'New';
};

const normalizePolybag = (val) => {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'yes' || v === 'true' || v === '1' || v === 'y') return 'Yes';
  return 'No';
};

const normalizeHasBox = (val) => {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'yes' || v === 'true' || v === '1' || v === 'y') return 'Yes';
  if (v === 'no' || v === 'false' || v === '0' || v === 'n') return 'No';
  return '';
};

const mapCsvRowsForTarget = (rawRows, targetType) => {
  const mapped = [];
  let skipped = 0;

  rawRows.forEach(r => {
    if (targetType === 'SETS') {
      const setNum = pickCol(r, ['set_number', 'set num', 'setnumber', 'set_num', 'number', 'item_number', 'item no']);
      if (!setNum) { skipped++; return; }
      const setName = pickCol(r, ['set_name', 'name', 'set name', 'title', 'description'], `Set ${setNum}`);
      const condition = normalizeCondition(pickCol(r, ['condition', 'cond', 'new/used'], 'New'));
      const rawHasBox = normalizeHasBox(pickCol(r, ['has_box', 'box', 'with_box', 'original_box'], ''));
      const rawNotes = pickCol(r, ['item_notes', 'notes', 'remarks', 'comment'], '');
      const packedNotes = buildNotesWithBox(rawNotes, rawHasBox);
      mapped.push({
        set_number: setNum,
        set_name: setName,
        theme: pickCol(r, ['theme', 'category', 'theme_name'], ''),
        year_released: parseReleaseYear(pickCol(r, ['year_released', 'year', 'release_year', 'released'], '')),
        quantity: Math.max(1, parseInt(pickCol(r, ['quantity', 'qty', 'owned'], '1'), 10) || 1),
        condition,
        has_box: rawHasBox,
        purchase_price: parseMoney(pickCol(r, ['purchase_price', 'cost', 'my cost', 'price', 'paid'], '0')),
        retail_price: parseMoney(pickCol(r, ['retail_price', 'msrp', 'retail', 'rrp'], '0')),
        part_out_value: parseMoney(pickCol(r, ['part_out_value', 'part_out', 'pov'], '0')),
        purchase_dt: pickCol(r, ['purchase_dt', 'purchase_date', 'date', 'purchased'], ''),
        new_shelf: pickCol(r, ['new_shelf', 'shelf', 'shelf_location', 'location', 'bin'], ''),
        store: pickCol(r, ['store', 'source', 'retailer', 'seller'], ''),
        polybag: normalizePolybag(pickCol(r, ['polybag', 'is_polybag'], 'No')),
        item_notes: packedNotes
      });
    } else if (targetType === 'MINIFIGS') {
      const figNum = pickCol(r, ['fig_number', 'fig num', 'fignumber', 'fig_num', 'item_number', 'number', 'item no']);
      if (!figNum) { skipped++; return; }
      const figName = pickCol(r, ['fig_name', 'name', 'fig name', 'title', 'description'], `Minifig ${figNum}`);
      mapped.push({
        fig_number: figNum,
        fig_name: figName,
        theme: pickCol(r, ['theme', 'category', 'theme_name'], ''),
        quantity: Math.max(1, parseInt(pickCol(r, ['quantity', 'qty', 'owned'], '1'), 10) || 1),
        condition: normalizeCondition(pickCol(r, ['condition', 'cond', 'new/used'], 'New')),
        purchase_price: parseMoney(pickCol(r, ['purchase_price', 'cost', 'my cost', 'price', 'paid'], '0')),
        shelf_location: pickCol(r, ['shelf_location', 'new_shelf', 'shelf', 'location', 'bin'], ''),
        status: pickCol(r, ['status'], 'In Collection'),
        notes: pickCol(r, ['notes', 'item_notes', 'remarks', 'comment'], '')
      });
    } else if (targetType === 'WISHLIST') {
      const itemNum = pickCol(r, ['item_number', 'set_number', 'fig_number', 'number', 'item no']);
      if (!itemNum) { skipped++; return; }
      const itemName = pickCol(r, ['item_name', 'set_name', 'fig_name', 'name', 'title'], `Item ${itemNum}`);
      const rawType = pickCol(r, ['item_type', 'type'], '').toUpperCase();
      const inferredType = rawType === 'MINIFIG' || rawType === 'SET'
        ? rawType
        : (/^[a-zA-Z]/.test(itemNum) ? 'MINIFIG' : 'SET');
      mapped.push({
        item_number: itemNum,
        item_name: itemName,
        item_type: inferredType,
        target_price: parseMoney(pickCol(r, ['target_price', 'price', 'max_price', 'budget'], '0')),
        priority: pickCol(r, ['priority'], 'Medium'),
        notes: pickCol(r, ['notes', 'item_notes', 'remarks'], '')
      });
    } else if (targetType === 'SALES') {
      const itemNum = pickCol(r, ['item_number', 'set_number', 'fig_number', 'number']);
      if (!itemNum) { skipped++; return; }
      const itemName = pickCol(r, ['item_name', 'set_name', 'fig_name', 'name'], `Item ${itemNum}`);
      mapped.push({
        item_number: itemNum,
        item_name: itemName,
        item_type: pickCol(r, ['item_type', 'type'], 'SET').toUpperCase(),
        sale_date: pickCol(r, ['sale_date', 'date', 'sold_date'], new Date().toISOString().split('T')[0]),
        sale_price: parseMoney(pickCol(r, ['sale_price', 'sold_price', 'price', 'revenue'], '0')),
        cost_price: parseMoney(pickCol(r, ['cost_price', 'purchase_price', 'cost'], '0')),
        platform_fees: parseMoney(pickCol(r, ['platform_fees', 'fees', 'fee'], '0')),
        shipping_cost: parseMoney(pickCol(r, ['shipping_cost', 'shipping'], '0')),
        platform: pickCol(r, ['platform', 'marketplace', 'channel'], 'eBay'),
        notes: pickCol(r, ['notes', 'remarks'], '')
      });
    }
  });

  return { mapped, skipped };
};

const SAMPLE_CSV_TEMPLATES = {
  SETS: {
    filename: 'sample_sets_import.csv',
    content: 'set_number,set_name,theme,year_released,quantity,condition,has_box,purchase_price,retail_price,part_out_value,purchase_dt,new_shelf,store,polybag,item_notes\n75192,Millennium Falcon,Star Wars,2017,1,New,Yes,649.99,849.99,1120.00,2025-11-15,Shelf A1,LEGO Store,No,UCS Box\n75301,Luke Skywalker X-Wing,Star Wars,2021,1,Used,No,28.00,49.99,64.50,2026-01-10,Shelf B2,Local Seller,No,Complete with instructions'
  },
  MINIFIGS: {
    filename: 'sample_minifigs_import.csv',
    content: 'fig_number,fig_name,theme,quantity,condition,purchase_price,shelf_location,status,notes\nsw0001a,Battle Droid Tan,Star Wars,3,Used,2.50,Case B2,In Collection,Clean joints\ncol24-11,Orc,Collectible Minifigures,1,New,5.00,Case B3,For Sale,Sealed'
  },
  WISHLIST: {
    filename: 'sample_wishlist_import.csv',
    content: 'item_number,item_name,item_type,target_price,priority,notes\n10316,The Lord of the Rings: Rivendell,SET,425.00,High,Watch for double points\nsw0540,Darth Revan,MINIFIG,220.00,Medium,Sealed polybag preferred'
  },
  SALES: {
    filename: 'sample_sales_import.csv',
    content: 'item_number,item_name,item_type,sale_date,sale_price,cost_price,platform_fees,shipping_cost,platform,notes\n75301,Luke Skywalker X-Wing Fighter,SET,2026-02-14,68.00,39.99,8.84,6.50,eBay,Sold fast'
  }
};

function App() {
  const [activeTab, setActiveTab] = useState('sets');
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [lastCachedTime, setLastCachedTime] = useState(() => localStorage.getItem(CACHE_KEYS.lastUpdated) || '');
  const [pendingQueue, setPendingQueue] = useState(() => readQueue());
  const isFlushingRef = useRef(false);

  const [sets, setSets] = useState(() => readCache(CACHE_KEYS.sets, []));
  const [loadingSets, setLoadingSets] = useState(() => readCache(CACHE_KEYS.sets, []).length === 0);
  const [filterPolybag, setFilterPolybag] = useState('ALL');
  const [filterSetTheme, setFilterSetTheme] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [minifigs, setMinifigs] = useState(() => readCache(CACHE_KEYS.minifigs, []));
  const [loadingMinifigs, setLoadingMinifigs] = useState(false);
  const [minifigSearchQuery, setMinifigSearchQuery] = useState('');
  const [minifigStatusFilter, setMinifigStatusFilter] = useState('ALL');
  const [filterFigTheme, setFilterFigTheme] = useState('ALL');

  const [wishlist, setWishlist] = useState(() => readCache(CACHE_KEYS.wishlist, []));
  const [loadingWishlist, setLoadingWishlist] = useState(false);
  const [wishlistSearchQuery, setWishlistSearchQuery] = useState('');

  const [sales, setSales] = useState(() => readCache(CACHE_KEYS.sales, []));
  const [loadingSales, setLoadingSales] = useState(false);
  const [salesSearchQuery, setSalesSearchQuery] = useState('');

  const [syncStatus, setSyncStatus] = useState('');

  const [sortField, setSortField] = useState('date_added');
  const [sortOrder, setSortOrder] = useState('desc');

  // Detail Sheet & Image Zoom State
  const [detailItem, setDetailItem] = useState(null);
  const [zoomedImageUrl, setZoomedImageUrl] = useState(null);

  // CSV Import Modal State
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importTargetType, setImportTargetType] = useState('SETS');
  const [importDuplicateMode, setImportDuplicateMode] = useState('ADD_QTY');
  const [importFileName, setImportFileName] = useState('');
  const [importParsedRows, setImportParsedRows] = useState([]);
  const [importSkippedCount, setImportSkippedCount] = useState(0);
  const [isImportingCsv, setIsImportingCsv] = useState(false);
  const csvFileInputRef = useRef(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSet, setEditingSet] = useState(null);
  const [isLookingUpSet, setIsLookingUpSet] = useState(false);
  const [formData, setFormData] = useState({
    set_number: '', set_name: '', theme: '', year_released: '', quantity: 1, condition: 'New', has_box: '',
    purchase_price: 0.0, retail_price: 0.0, part_out_value: 0.0, purchase_dt: '', new_shelf: '', item_notes: '', store: '', polybag: 'No'
  });

  const [isFigModalOpen, setIsFigModalOpen] = useState(false);
  const [editingFig, setEditingFig] = useState(null);
  const [isLookingUpFig, setIsLookingUpFig] = useState(false);
  const [figFormData, setFigFormData] = useState({
    fig_number: '', fig_name: '', theme: '', quantity: 1, condition: 'New',
    purchase_price: 0.0, shelf_location: '', notes: '', status: 'In Collection'
  });

  const [isWishModalOpen, setIsWishModalOpen] = useState(false);
  const [editingWish, setEditingWish] = useState(null);
  const [isLookingUpWish, setIsLookingUpWish] = useState(false);
  const [wishFormData, setWishFormData] = useState({
    item_number: '', item_name: '', item_type: 'SET', target_price: 0.0, priority: 'Medium', notes: ''
  });

  const [isSaleModalOpen, setIsSaleModalOpen] = useState(false);
  const [editingSale, setEditingSale] = useState(null);
  const [saleSourceItem, setSaleSourceItem] = useState(null);
  const [deductFromInventory, setDeductFromInventory] = useState(false);
  const [saleFormData, setSaleFormData] = useState({
    item_number: '', item_name: '', item_type: 'SET', sale_date: '',
    sale_price: 0.0, cost_price: 0.0, platform_fees: 0.0, shipping_cost: 0.0, platform: 'eBay', notes: ''
  });

  const [isScanModalOpen, setIsScanModalOpen] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const fileInputRef = useRef(null);

  const enqueueOfflineAction = (action) => {
    const updated = [...readQueue(), { ...action, queueId: Date.now() + Math.random(), createdAt: new Date().toISOString() }];
    writeQueue(updated);
    setPendingQueue(updated);
  };

  const updateOfflineQueueByTempId = (tempId, newBody, remove = false) => {
    const current = readQueue();
    const updated = remove
      ? current.filter(q => q.tempId !== tempId)
      : current.map(q => (q.tempId === tempId ? { ...q, body: newBody } : q));
    writeQueue(updated);
    setPendingQueue(updated);
  };

  const fetchSets = async () => {
    if (sets.length === 0) setLoadingSets(true);
    try {
      const res = await fetch(`${API_BASE}/sets`);
      if (res.ok) {
        const data = await res.json();
        setSets(data);
        writeCache(CACHE_KEYS.sets, data);
        setLastCachedTime(localStorage.getItem(CACHE_KEYS.lastUpdated) || '');
      }
    } catch (err) {
      console.warn("Offline or server unreachable (using cached sets):", err);
    } finally {
      setLoadingSets(false);
    }
  };

  const fetchMinifigs = async () => {
    if (minifigs.length === 0) setLoadingMinifigs(true);
    try {
      const res = await fetch(`${API_BASE}/minifigs`);
      if (res.ok) {
        const data = await res.json();
        setMinifigs(data);
        writeCache(CACHE_KEYS.minifigs, data);
        setLastCachedTime(localStorage.getItem(CACHE_KEYS.lastUpdated) || '');
      }
    } catch (err) {
      console.warn("Offline or server unreachable (using cached minifigs):", err);
    } finally {
      setLoadingMinifigs(false);
    }
  };

  const fetchWishlist = async () => {
    if (wishlist.length === 0) setLoadingWishlist(true);
    try {
      const res = await fetch(`${API_BASE}/wishlist`);
      if (res.ok) {
        const data = await res.json();
        setWishlist(data);
        writeCache(CACHE_KEYS.wishlist, data);
        setLastCachedTime(localStorage.getItem(CACHE_KEYS.lastUpdated) || '');
      }
    } catch (err) {
      console.warn("Offline or server unreachable (using cached wishlist):", err);
    } finally {
      setLoadingWishlist(false);
    }
  };

  const fetchSales = async () => {
    if (sales.length === 0) setLoadingSales(true);
    try {
      const res = await fetch(`${API_BASE}/sales`);
      if (res.ok) {
        const data = await res.json();
        setSales(data);
        writeCache(CACHE_KEYS.sales, data);
        setLastCachedTime(localStorage.getItem(CACHE_KEYS.lastUpdated) || '');
      }
    } catch (err) {
      console.warn("Offline or server unreachable (using cached sales):", err);
    } finally {
      setLoadingSales(false);
    }
  };

  const flushOfflineQueue = async (silent = false) => {
    const queue = readQueue();
    if (!queue.length || !navigator.onLine || isFlushingRef.current) return 0;

    isFlushingRef.current = true;
    if (!silent) setSyncStatus(`Uploading ${queue.length} offline change(s) to server...`);

    const remaining = [];
    let uploadedCount = 0;

    for (const item of queue) {
      try {
        const res = await fetch(`${API_BASE}${item.endpoint}`, {
          method: item.method,
          headers: item.body ? { 'Content-Type': 'application/json' } : undefined,
          body: item.body ? JSON.stringify(item.body) : undefined
        });
        if (res.ok || res.status === 404) {
          uploadedCount++;
        } else {
          remaining.push(item);
        }
      } catch (err) {
        remaining.push(item);
      }
    }

    writeQueue(remaining);
    setPendingQueue(remaining);
    isFlushingRef.current = false;

    if (uploadedCount > 0) {
      await Promise.all([fetchSets(), fetchMinifigs(), fetchWishlist(), fetchSales()]);
      if (!silent) {
        setSyncStatus(`✅ Uploaded ${uploadedCount} offline change(s) and updated local cache!`);
      }
    }
    return uploadedCount;
  };

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      flushOfflineQueue(false);
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (navigator.onLine) {
      flushOfflineQueue(true).then((uploaded) => {
        if (!uploaded) {
          fetchSets();
          fetchMinifigs();
          fetchWishlist();
          fetchSales();
        }
      });
    }
  }, []);

  const handleSort = (field) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder(field === 'date_added' || field === 'sale_date' || field === 'year_released' || field === 'part_out_value' || field === 'retail_price' ? 'desc' : 'asc');
    }
  };

  const backfillMissingSetMetadata = async (currentSetsList) => {
    const targetSets = (currentSetsList || []).filter(
      s =>
        s.id > 0 &&
        s.set_number &&
        (!(Number(s.year_released) > 0) ||
          !String(s.theme || '').trim() ||
          !(Number(s.retail_price) > 0))
    );
    if (!targetSets.length) return 0;

    // Group rows by normalized set_number so each unique set is looked up only once
    const groups = new Map();
    targetSets.forEach(s => {
      const key = String(s.set_number).trim().toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    });

    const uniqueKeys = Array.from(groups.keys());
    let updatedRowsCount = 0;

    for (let i = 0; i < uniqueKeys.length; i++) {
      const key = uniqueKeys[i];
      const matchingRows = groups.get(key);
      const sampleRow = matchingRows[0];
      const sampleSetNum = String(sampleRow.set_number).trim();
      const sampleCond = sampleRow.condition || 'New';
      setSyncStatus(`📅 Updating year, theme & MSRP (${i + 1}/${uniqueKeys.length})...`);

      try {
        const res = await fetch(
          `${API_BASE}/lookup/SET/${encodeURIComponent(sampleSetNum)}?part_out=false&condition=${encodeURIComponent(sampleCond)}`
        );
        if (!res.ok) continue;
        const info = await res.json();
        const fetchedYear = parseReleaseYear(info.year_released);
        const fetchedTheme = info.theme ? decodeHtml(info.theme).trim() : '';
        const fetchedRetail = parseFloat(info.retail_price);
        const validRetail = Number.isFinite(fetchedRetail) && fetchedRetail > 0 ? fetchedRetail : 0;

        if (!fetchedYear && !fetchedTheme && !validRetail) continue;

        for (const row of matchingRows) {
          const nextYear = Number(row.year_released) > 0 ? Number(row.year_released) : fetchedYear;
          const nextTheme = String(row.theme || '').trim() || fetchedTheme;
          const nextRetail = Number(row.retail_price) > 0 ? Number(row.retail_price) : validRetail;

          const yearChanged = nextYear !== (Number(row.year_released) > 0 ? Number(row.year_released) : null);
          const themeChanged = nextTheme !== String(row.theme || '').trim();
          const retailChanged = nextRetail !== (Number(row.retail_price) > 0 ? Number(row.retail_price) : 0);

          if (!yearChanged && !themeChanged && !retailChanged) {
            continue;
          }

          const payload = {
            set_number: row.set_number,
            set_name: row.set_name,
            theme: nextTheme || null,
            year_released: nextYear || null,
            quantity: row.quantity || 1,
            condition: row.condition || 'New',
            purchase_price: row.purchase_price || 0.0,
            retail_price: nextRetail || 0.0,
            part_out_value: row.part_out_value || 0.0,
            purchase_dt: row.purchase_dt || null,
            new_shelf: row.new_shelf || null,
            item_notes: row.item_notes || null,
            store: row.store || null,
            polybag: row.polybag || 'No'
          };

          const putRes = await fetch(`${API_BASE}/sets/${row.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          if (putRes.ok) updatedRowsCount++;
        }
      } catch (err) {
        console.warn(`Metadata lookup failed for ${sampleSetNum}:`, err);
      }
    }

    return updatedRowsCount;
  };

  const handleSync = async () => {
    if (!navigator.onLine) {
      setSyncStatus('📴 You are offline — changes are queued safely on your phone.');
      return;
    }
    await flushOfflineQueue(false);
    setSyncStatus('Syncing prices with BrickLink API...');
    let baseMsg = 'Sync completed & saved offline.';
    try {
      const res = await fetch(`${API_BASE}/sync-bricklink`, { method: 'POST' });
      const data = await res.json();
      if (data.message) baseMsg = data.message;
    } catch (err) {
      setSyncStatus('Error syncing with BrickLink (offline cache preserved).');
      return;
    }

    let latestSets = sets;
    try {
      const freshRes = await fetch(`${API_BASE}/sets`);
      if (freshRes.ok) {
        latestSets = await freshRes.json();
        setSets(latestSets);
        writeCache(CACHE_KEYS.sets, latestSets);
      }
    } catch (err) {
      console.warn('Could not refresh sets before metadata backfill:', err);
    }

    const backfilledCount = await backfillMissingSetMetadata(latestSets);
    await Promise.all([fetchSets(), fetchMinifigs(), fetchWishlist(), fetchSales()]);
    setSyncStatus(
      backfilledCount > 0
        ? `✅ ${baseMsg} Updated year, theme & MSRP on ${backfilledCount} set(s).`
        : `✅ ${baseMsg}`
    );
  };

  // --- CSV IMPORT HANDLERS ---
  const handleOpenImportModal = () => {
    const defaultTarget =
      activeTab === 'minifigs' ? 'MINIFIGS' :
      activeTab === 'wishlist' ? 'WISHLIST' :
      activeTab === 'sales' ? 'SALES' : 'SETS';
    setImportTargetType(defaultTarget);
    setImportDuplicateMode('SEPARATE');
    setImportFileName('');
    setImportParsedRows([]);
    setImportSkippedCount(0);
    setIsImportModalOpen(true);
  };

  const handleCsvFileSelected = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setImportFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const rawRows = parseCSVText(ev.target.result || '');
      const { mapped, skipped } = mapCsvRowsForTarget(rawRows, importTargetType);
      setImportParsedRows(mapped);
      setImportSkippedCount(skipped);
    };
    reader.readAsText(file);
  };

  const handleImportTargetChange = (newTarget) => {
    setImportTargetType(newTarget);
    if (csvFileInputRef.current && csvFileInputRef.current.files[0]) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const rawRows = parseCSVText(ev.target.result || '');
        const { mapped, skipped } = mapCsvRowsForTarget(rawRows, newTarget);
        setImportParsedRows(mapped);
        setImportSkippedCount(skipped);
      };
      reader.readAsText(csvFileInputRef.current.files[0]);
    } else {
      setImportParsedRows([]);
      setImportSkippedCount(0);
    }
  };

  const handleDownloadSampleCsv = () => {
    const tpl = SAMPLE_CSV_TEMPLATES[importTargetType];
    const blob = new Blob([tpl.content], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.setAttribute('href', url);
    a.setAttribute('download', tpl.filename);
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const handleConfirmCsvImport = async () => {
    if (!importParsedRows.length) return;
    setIsImportingCsv(true);

    let addedCount = 0;
    let updatedCount = 0;
    let skippedDupes = 0;
    const apiOperations = [];

    if (importTargetType === 'SETS') {
      let nextSets = [...sets];
      importParsedRows.forEach((row, idx) => {
        const matchIndex = nextSets.findIndex(
          s => String(s.set_number).trim().toLowerCase() === String(row.set_number).trim().toLowerCase() &&
               (s.condition || 'New').toLowerCase() === (row.condition || 'New').toLowerCase()
        );

        if (matchIndex !== -1 && importDuplicateMode === 'SKIP') {
          skippedDupes++;
          return;
        }

        if (matchIndex !== -1 && importDuplicateMode === 'ADD_QTY') {
          const existing = nextSets[matchIndex];
          const newQty = (existing.quantity || 1) + (row.quantity || 1);
          const merged = {
            ...existing,
            quantity: newQty,
            set_name: row.set_name || existing.set_name,
            theme: row.theme || existing.theme,
            year_released: row.year_released || existing.year_released,
            retail_price: row.retail_price || existing.retail_price || 0,
            part_out_value: row.part_out_value || existing.part_out_value || 0,
            new_shelf: row.new_shelf || existing.new_shelf,
            store: row.store || existing.store,
            item_notes: row.item_notes || existing.item_notes,
            _pendingSync: !navigator.onLine
          };
          nextSets[matchIndex] = merged;
          updatedCount++;
          if (existing.id > 0) {
            apiOperations.push({
              endpoint: `/sets/${existing.id}`,
              method: 'PUT',
              body: {
                set_number: merged.set_number,
                set_name: merged.set_name,
                theme: merged.theme || null,
                year_released: merged.year_released || null,
                quantity: merged.quantity,
                condition: merged.condition || 'New',
                purchase_price: merged.purchase_price || 0,
                retail_price: merged.retail_price || 0,
                part_out_value: merged.part_out_value || 0,
                purchase_dt: merged.purchase_dt || null,
                new_shelf: merged.new_shelf || null,
                item_notes: merged.item_notes || null,
                store: merged.store || null,
                polybag: merged.polybag || 'No'
              }
            });
          }
        } else {
          const tempId = -(Date.now() + idx + Math.random());
          const newItem = {
            ...row,
            id: tempId,
            created_at: new Date().toISOString(),
            _pendingSync: !navigator.onLine
          };
          nextSets = [newItem, ...nextSets];
          addedCount++;
          apiOperations.push({
            endpoint: '/sets',
            method: 'POST',
            tempId,
            body: {
              set_number: row.set_number,
              set_name: row.set_name,
              theme: row.theme || null,
              year_released: row.year_released || null,
              quantity: row.quantity || 1,
              condition: row.condition || 'New',
              purchase_price: row.purchase_price || 0,
              retail_price: row.retail_price || 0,
              part_out_value: row.part_out_value || 0,
              purchase_dt: row.purchase_dt || null,
              new_shelf: row.new_shelf || null,
              item_notes: row.item_notes || null,
              store: row.store || null,
              polybag: row.polybag || 'No'
            }
          });
        }
      });
      setSets(nextSets);
      writeCache(CACHE_KEYS.sets, nextSets);
    } else if (importTargetType === 'MINIFIGS') {
      let nextFigs = [...minifigs];
      importParsedRows.forEach((row, idx) => {
        const matchIndex = nextFigs.findIndex(
          f => String(f.fig_number).trim().toLowerCase() === String(row.fig_number).trim().toLowerCase() &&
               (f.condition || 'New').toLowerCase() === (row.condition || 'New').toLowerCase()
        );

        if (matchIndex !== -1 && importDuplicateMode === 'SKIP') {
          skippedDupes++;
          return;
        }

        if (matchIndex !== -1 && importDuplicateMode === 'ADD_QTY') {
          const existing = nextFigs[matchIndex];
          const merged = {
            ...existing,
            quantity: (existing.quantity || 1) + (row.quantity || 1),
            fig_name: row.fig_name || existing.fig_name,
            theme: row.theme || existing.theme,
            shelf_location: row.shelf_location || existing.shelf_location,
            notes: row.notes || existing.notes,
            _pendingSync: !navigator.onLine
          };
          nextFigs[matchIndex] = merged;
          updatedCount++;
          if (existing.id > 0) {
            apiOperations.push({
              endpoint: `/minifigs/${existing.id}`,
              method: 'PUT',
              body: {
                fig_number: merged.fig_number,
                fig_name: merged.fig_name,
                theme: merged.theme || null,
                quantity: merged.quantity,
                condition: merged.condition || 'New',
                purchase_price: merged.purchase_price || 0,
                shelf_location: merged.shelf_location || null,
                status: merged.status || 'In Collection',
                notes: merged.notes || null
              }
            });
          }
        } else {
          const tempId = -(Date.now() + idx + Math.random());
          const newItem = {
            ...row,
            id: tempId,
            created_at: new Date().toISOString(),
            _pendingSync: !navigator.onLine
          };
          nextFigs = [newItem, ...nextFigs];
          addedCount++;
          apiOperations.push({
            endpoint: '/minifigs',
            method: 'POST',
            tempId,
            body: {
              fig_number: row.fig_number,
              fig_name: row.fig_name,
              theme: row.theme || null,
              quantity: row.quantity || 1,
              condition: row.condition || 'New',
              purchase_price: row.purchase_price || 0,
              shelf_location: row.shelf_location || null,
              status: row.status || 'In Collection',
              notes: row.notes || null
            }
          });
        }
      });
      setMinifigs(nextFigs);
      writeCache(CACHE_KEYS.minifigs, nextFigs);
    } else if (importTargetType === 'WISHLIST') {
      let nextWish = [...wishlist];
      importParsedRows.forEach((row, idx) => {
        const matchIndex = nextWish.findIndex(
          w => String(w.item_number).trim().toLowerCase() === String(row.item_number).trim().toLowerCase()
        );
        if (matchIndex !== -1 && importDuplicateMode === 'SKIP') {
          skippedDupes++;
          return;
        }
        const tempId = -(Date.now() + idx + Math.random());
        const newItem = {
          ...row,
          id: tempId,
          created_at: new Date().toISOString(),
          _pendingSync: !navigator.onLine
        };
        nextWish = [newItem, ...nextWish];
        addedCount++;
        apiOperations.push({
          endpoint: '/wishlist',
          method: 'POST',
          tempId,
          body: {
            item_number: row.item_number,
            item_name: row.item_name,
            item_type: row.item_type || 'SET',
            target_price: row.target_price || 0,
            priority: row.priority || 'Medium',
            notes: row.notes || null
          }
        });
      });
      setWishlist(nextWish);
      writeCache(CACHE_KEYS.wishlist, nextWish);
    } else if (importTargetType === 'SALES') {
      let nextSales = [...sales];
      importParsedRows.forEach((row, idx) => {
        const tempId = -(Date.now() + idx + Math.random());
        const newItem = {
          ...row,
          id: tempId,
          created_at: new Date().toISOString(),
          _pendingSync: !navigator.onLine
        };
        nextSales = [newItem, ...nextSales];
        addedCount++;
        apiOperations.push({
          endpoint: '/sales',
          method: 'POST',
          tempId,
          body: {
            item_number: row.item_number,
            item_name: row.item_name,
            item_type: row.item_type || 'SET',
            sale_date: row.sale_date,
            sale_price: row.sale_price || 0,
            cost_price: row.cost_price || 0,
            platform_fees: row.platform_fees || 0,
            shipping_cost: row.shipping_cost || 0,
            platform: row.platform || 'eBay',
            notes: row.notes || null
          }
        });
      });
      setSales(nextSales);
      writeCache(CACHE_KEYS.sales, nextSales);
    }

    if (!navigator.onLine) {
      apiOperations.forEach(op => enqueueOfflineAction(op));
    } else {
      for (const op of apiOperations) {
        try {
          const res = await fetch(`${API_BASE}${op.endpoint}`, {
            method: op.method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(op.body)
          });
          if (!res.ok) enqueueOfflineAction(op);
        } catch (err) {
          enqueueOfflineAction(op);
        }
      }
      if (importTargetType === 'SETS') await fetchSets();
      if (importTargetType === 'MINIFIGS') await fetchMinifigs();
      if (importTargetType === 'WISHLIST') await fetchWishlist();
      if (importTargetType === 'SALES') await fetchSales();
    }

    setIsImportingCsv(false);
    setIsImportModalOpen(false);
    setActiveTab(importTargetType.toLowerCase());
    setSyncStatus(
      `📥 Imported ${addedCount} added, ${updatedCount} updated${skippedDupes ? `, ${skippedDupes} skipped` : ''}.`
    );
  };

  // --- SETS CRUD & LOOKUP ---
  const handleLookupSet = async (setNumOverride, condOverride) => {
    const targetNum = String(setNumOverride ?? formData.set_number).trim();
    const targetCond = condOverride ?? formData.condition;
    if (!targetNum) return;
    setIsLookingUpSet(true);
    try {
      const res = await fetch(
        `${API_BASE}/lookup/SET/${encodeURIComponent(targetNum)}?part_out=true&condition=${encodeURIComponent(targetCond)}`
      );
      if (res.ok) {
        const info = await res.json();
        setFormData(prev => ({
          ...prev,
          set_name: info.name ? decodeHtml(info.name) : prev.set_name,
          theme: info.theme ? decodeHtml(info.theme) : prev.theme,
          year_released: parseReleaseYear(info.year_released) || prev.year_released,
          retail_price: parseFloat(info.retail_price) > 0 ? parseFloat(info.retail_price) : prev.retail_price,
          part_out_value: parseFloat(info.part_out_value) > 0 ? parseFloat(info.part_out_value) : prev.part_out_value
        }));
      }
    } catch (err) {
      console.warn("Lookup failed:", err);
    } finally {
      setIsLookingUpSet(false);
    }
  };

  const openAddSetModal = () => {
    setEditingSet(null);
    setFormData({
      set_number: '', set_name: '', theme: '', year_released: '', quantity: 1, condition: 'New', has_box: 'Yes',
      purchase_price: 0.0, retail_price: 0.0, part_out_value: 0.0,
      purchase_dt: new Date().toISOString().split('T')[0], new_shelf: '', item_notes: '', store: '', polybag: 'No'
    });
    setIsModalOpen(true);
  };

  const openEditSetModal = (item) => {
    const { hasBox, cleanNotes } = parseSetBoxInfo(item);
    setEditingSet(item);
    setFormData({
      set_number: item.set_number || '',
      set_name: item.set_name || '',
      theme: item.theme || '',
      year_released: item.year_released > 0 ? item.year_released : '',
      quantity: item.quantity || 1,
      condition: item.condition || 'New',
      has_box: hasBox || (item.condition === 'New' ? 'Yes' : ''),
      purchase_price: item.purchase_price || 0,
      retail_price: item.retail_price || 0,
      part_out_value: item.part_out_value || 0,
      purchase_dt: item.purchase_dt || '',
      new_shelf: item.new_shelf || '',
      item_notes: cleanNotes,
      store: item.store || '',
      polybag: item.polybag || 'No'
    });
    setIsModalOpen(true);
  };

  const handleSaveSet = async (e) => {
    e.preventDefault();
    const packedNotes = buildNotesWithBox(formData.item_notes, formData.has_box);
    const payload = {
      set_number: formData.set_number.trim(),
      set_name: formData.set_name.trim(),
      theme: formData.theme.trim() || null,
      year_released: parseReleaseYear(formData.year_released) || null,
      quantity: parseInt(formData.quantity, 10) || 1,
      condition: formData.condition,
      purchase_price: parseFloat(formData.purchase_price) || 0,
      retail_price: parseFloat(formData.retail_price) || 0,
      part_out_value: parseFloat(formData.part_out_value) || 0,
      purchase_dt: formData.purchase_dt || null,
      new_shelf: formData.new_shelf.trim() || null,
      item_notes: packedNotes || null,
      store: formData.store.trim() || null,
      polybag: formData.polybag || 'No'
    };

    if (editingSet) {
      const updatedItem = { ...editingSet, ...payload, _pendingSync: !navigator.onLine };
      const updatedList = sets.map(s => (s.id === editingSet.id ? updatedItem : s));
      setSets(updatedList);
      writeCache(CACHE_KEYS.sets, updatedList);
      setIsModalOpen(false);

      if (editingSet.id < 0) {
        updateOfflineQueueByTempId(editingSet.id, payload, false);
        return;
      }

      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: `/sets/${editingSet.id}`, method: 'PUT', body: payload });
        return;
      }

      try {
        const res = await fetch(`${API_BASE}/sets/${editingSet.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchSets();
        else enqueueOfflineAction({ endpoint: `/sets/${editingSet.id}`, method: 'PUT', body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: `/sets/${editingSet.id}`, method: 'PUT', body: payload });
      }
    } else {
      const tempId = -(Date.now() + Math.random());
      const optimisticItem = { ...payload, id: tempId, created_at: new Date().toISOString(), _pendingSync: !navigator.onLine };
      const updatedList = [optimisticItem, ...sets];
      setSets(updatedList);
      writeCache(CACHE_KEYS.sets, updatedList);
      setIsModalOpen(false);

      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: '/sets', method: 'POST', tempId, body: payload });
        return;
      }

      try {
        const res = await fetch(`${API_BASE}/sets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchSets();
        else enqueueOfflineAction({ endpoint: '/sets', method: 'POST', tempId, body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: '/sets', method: 'POST', tempId, body: payload });
      }
    }
  };

  const handleDeleteSet = async (item) => {
    if (!window.confirm(`Delete ${item.set_name} (${item.set_number})?`)) return;
    const updatedList = sets.filter(s => s.id !== item.id);
    setSets(updatedList);
    writeCache(CACHE_KEYS.sets, updatedList);
    if (detailItem?.data?.id === item.id) setDetailItem(null);

    if (item.id < 0) {
      updateOfflineQueueByTempId(item.id, null, true);
      return;
    }
    if (!navigator.onLine) {
      enqueueOfflineAction({ endpoint: `/sets/${item.id}`, method: 'DELETE' });
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/sets/${item.id}`, { method: 'DELETE' });
      if (!res.ok) enqueueOfflineAction({ endpoint: `/sets/${item.id}`, method: 'DELETE' });
    } catch {
      enqueueOfflineAction({ endpoint: `/sets/${item.id}`, method: 'DELETE' });
    }
  };

  // --- MINIFIGS CRUD & LOOKUP ---
  const handleLookupFig = async (figNumOverride) => {
    const targetNum = String(figNumOverride ?? figFormData.fig_number).trim();
    if (!targetNum) return;
    setIsLookingUpFig(true);
    try {
      const res = await fetch(`${API_BASE}/lookup/MINIFIG/${encodeURIComponent(targetNum)}`);
      if (res.ok) {
        const info = await res.json();
        setFigFormData(prev => ({
          ...prev,
          fig_name: info.name ? decodeHtml(info.name) : prev.fig_name,
          theme: info.theme ? decodeHtml(info.theme) : prev.theme
        }));
      }
    } catch (err) {
      console.warn("Minifig lookup failed:", err);
    } finally {
      setIsLookingUpFig(false);
    }
  };

  const openAddFigModal = () => {
    setEditingFig(null);
    setFigFormData({
      fig_number: '', fig_name: '', theme: '', quantity: 1, condition: 'New',
      purchase_price: 0.0, shelf_location: '', notes: '', status: 'In Collection'
    });
    setIsFigModalOpen(true);
  };

  const openEditFigModal = (item) => {
    setEditingFig(item);
    setFigFormData({
      fig_number: item.fig_number || '',
      fig_name: item.fig_name || '',
      theme: item.theme || '',
      quantity: item.quantity || 1,
      condition: item.condition || 'New',
      purchase_price: item.purchase_price || 0,
      shelf_location: item.shelf_location || '',
      notes: item.notes || '',
      status: item.status || 'In Collection'
    });
    setIsFigModalOpen(true);
  };

  const handleSaveFig = async (e) => {
    e.preventDefault();
    const payload = {
      fig_number: figFormData.fig_number.trim(),
      fig_name: figFormData.fig_name.trim(),
      theme: figFormData.theme.trim() || null,
      quantity: parseInt(figFormData.quantity, 10) || 1,
      condition: figFormData.condition,
      purchase_price: parseFloat(figFormData.purchase_price) || 0,
      shelf_location: figFormData.shelf_location.trim() || null,
      notes: figFormData.notes.trim() || null,
      status: figFormData.status || 'In Collection'
    };

    if (editingFig) {
      const updatedItem = { ...editingFig, ...payload, _pendingSync: !navigator.onLine };
      const updatedList = minifigs.map(f => (f.id === editingFig.id ? updatedItem : f));
      setMinifigs(updatedList);
      writeCache(CACHE_KEYS.minifigs, updatedList);
      setIsFigModalOpen(false);

      if (editingFig.id < 0) {
        updateOfflineQueueByTempId(editingFig.id, payload, false);
        return;
      }
      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: `/minifigs/${editingFig.id}`, method: 'PUT', body: payload });
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/minifigs/${editingFig.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchMinifigs();
        else enqueueOfflineAction({ endpoint: `/minifigs/${editingFig.id}`, method: 'PUT', body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: `/minifigs/${editingFig.id}`, method: 'PUT', body: payload });
      }
    } else {
      const tempId = -(Date.now() + Math.random());
      const optimisticItem = { ...payload, id: tempId, created_at: new Date().toISOString(), _pendingSync: !navigator.onLine };
      const updatedList = [optimisticItem, ...minifigs];
      setMinifigs(updatedList);
      writeCache(CACHE_KEYS.minifigs, updatedList);
      setIsFigModalOpen(false);

      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: '/minifigs', method: 'POST', tempId, body: payload });
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/minifigs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchMinifigs();
        else enqueueOfflineAction({ endpoint: '/minifigs', method: 'POST', tempId, body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: '/minifigs', method: 'POST', tempId, body: payload });
      }
    }
  };

  const handleDeleteFig = async (item) => {
    if (!window.confirm(`Delete ${item.fig_name} (${item.fig_number})?`)) return;
    const updatedList = minifigs.filter(f => f.id !== item.id);
    setMinifigs(updatedList);
    writeCache(CACHE_KEYS.minifigs, updatedList);
    if (detailItem?.data?.id === item.id) setDetailItem(null);

    if (item.id < 0) {
      updateOfflineQueueByTempId(item.id, null, true);
      return;
    }
    if (!navigator.onLine) {
      enqueueOfflineAction({ endpoint: `/minifigs/${item.id}`, method: 'DELETE' });
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/minifigs/${item.id}`, { method: 'DELETE' });
      if (!res.ok) enqueueOfflineAction({ endpoint: `/minifigs/${item.id}`, method: 'DELETE' });
    } catch {
      enqueueOfflineAction({ endpoint: `/minifigs/${item.id}`, method: 'DELETE' });
    }
  };

  // --- WISHLIST CRUD & LOOKUP ---
  const handleLookupWish = async () => {
    const targetNum = String(wishFormData.item_number).trim();
    if (!targetNum) return;
    setIsLookingUpWish(true);
    try {
      const res = await fetch(`${API_BASE}/lookup/${wishFormData.item_type}/${encodeURIComponent(targetNum)}`);
      if (res.ok) {
        const info = await res.json();
        setWishFormData(prev => ({
          ...prev,
          item_name: info.name ? decodeHtml(info.name) : prev.item_name,
          target_price: parseFloat(info.retail_price) > 0 ? parseFloat(info.retail_price) : prev.target_price
        }));
      }
    } catch (err) {
      console.warn("Wishlist lookup failed:", err);
    } finally {
      setIsLookingUpWish(false);
    }
  };

  const openAddWishModal = () => {
    setEditingWish(null);
    setWishFormData({ item_number: '', item_name: '', item_type: 'SET', target_price: 0.0, priority: 'Medium', notes: '' });
    setIsWishModalOpen(true);
  };

  const openEditWishModal = (item) => {
    setEditingWish(item);
    setWishFormData({
      item_number: item.item_number || '',
      item_name: item.item_name || '',
      item_type: item.item_type || 'SET',
      target_price: item.target_price || 0,
      priority: item.priority || 'Medium',
      notes: item.notes || ''
    });
    setIsWishModalOpen(true);
  };

  const handleSaveWish = async (e) => {
    e.preventDefault();
    const payload = {
      item_number: wishFormData.item_number.trim(),
      item_name: wishFormData.item_name.trim(),
      item_type: wishFormData.item_type,
      target_price: parseFloat(wishFormData.target_price) || 0,
      priority: wishFormData.priority || 'Medium',
      notes: wishFormData.notes.trim() || null
    };

    if (editingWish) {
      const updatedItem = { ...editingWish, ...payload, _pendingSync: !navigator.onLine };
      const updatedList = wishlist.map(w => (w.id === editingWish.id ? updatedItem : w));
      setWishlist(updatedList);
      writeCache(CACHE_KEYS.wishlist, updatedList);
      setIsWishModalOpen(false);

      if (editingWish.id < 0) {
        updateOfflineQueueByTempId(editingWish.id, payload, false);
        return;
      }
      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: `/wishlist/${editingWish.id}`, method: 'PUT', body: payload });
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/wishlist/${editingWish.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchWishlist();
        else enqueueOfflineAction({ endpoint: `/wishlist/${editingWish.id}`, method: 'PUT', body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: `/wishlist/${editingWish.id}`, method: 'PUT', body: payload });
      }
    } else {
      const tempId = -(Date.now() + Math.random());
      const optimisticItem = { ...payload, id: tempId, created_at: new Date().toISOString(), _pendingSync: !navigator.onLine };
      const updatedList = [optimisticItem, ...wishlist];
      setWishlist(updatedList);
      writeCache(CACHE_KEYS.wishlist, updatedList);
      setIsWishModalOpen(false);

      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: '/wishlist', method: 'POST', tempId, body: payload });
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/wishlist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchWishlist();
        else enqueueOfflineAction({ endpoint: '/wishlist', method: 'POST', tempId, body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: '/wishlist', method: 'POST', tempId, body: payload });
      }
    }
  };

  const handleDeleteWish = async (item) => {
    if (!window.confirm(`Remove ${item.item_name} from wishlist?`)) return;
    const updatedList = wishlist.filter(w => w.id !== item.id);
    setWishlist(updatedList);
    writeCache(CACHE_KEYS.wishlist, updatedList);

    if (item.id < 0) {
      updateOfflineQueueByTempId(item.id, null, true);
      return;
    }
    if (!navigator.onLine) {
      enqueueOfflineAction({ endpoint: `/wishlist/${item.id}`, method: 'DELETE' });
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/wishlist/${item.id}`, { method: 'DELETE' });
      if (!res.ok) enqueueOfflineAction({ endpoint: `/wishlist/${item.id}`, method: 'DELETE' });
    } catch {
      enqueueOfflineAction({ endpoint: `/wishlist/${item.id}`, method: 'DELETE' });
    }
  };

  const handleMoveWishToInventory = (wishItem) => {
    if (wishItem.item_type === 'MINIFIG') {
      setEditingFig(null);
      setFigFormData({
        fig_number: wishItem.item_number,
        fig_name: wishItem.item_name,
        theme: '',
        quantity: 1,
        condition: 'New',
        purchase_price: wishItem.target_price || 0,
        shelf_location: '',
        notes: wishItem.notes || '',
        status: 'In Collection'
      });
      setIsFigModalOpen(true);
    } else {
      setEditingSet(null);
      setFormData({
        set_number: wishItem.item_number,
        set_name: wishItem.item_name,
        theme: '',
        year_released: '',
        quantity: 1,
        condition: 'New',
        has_box: 'Yes',
        purchase_price: wishItem.target_price || 0,
        retail_price: wishItem.target_price || 0,
        part_out_value: 0,
        purchase_dt: new Date().toISOString().split('T')[0],
        new_shelf: '',
        item_notes: wishItem.notes || '',
        store: '',
        polybag: 'No'
      });
      setIsModalOpen(true);
    }
  };

  // --- SALES CRUD & RECORD SALE ---
  const openAddSaleModal = (sourceItem = null, sourceType = 'SET') => {
    setEditingSale(null);
    setSaleSourceItem(sourceItem);
    setDeductFromInventory(Boolean(sourceItem));
    if (sourceItem) {
      const isFig = sourceType === 'MINIFIG';
      setSaleFormData({
        item_number: isFig ? sourceItem.fig_number : sourceItem.set_number,
        item_name: isFig ? sourceItem.fig_name : sourceItem.set_name,
        item_type: isFig ? 'MINIFIG' : 'SET',
        sale_date: new Date().toISOString().split('T')[0],
        sale_price: isFig ? (sourceItem.bricklink_avg_price || 0) : (sourceItem.part_out_value || sourceItem.retail_price || 0),
        cost_price: sourceItem.purchase_price || 0,
        platform_fees: 0,
        shipping_cost: 0,
        platform: 'eBay',
        notes: ''
      });
    } else {
      setSaleFormData({
        item_number: '', item_name: '', item_type: 'SET',
        sale_date: new Date().toISOString().split('T')[0],
        sale_price: 0, cost_price: 0, platform_fees: 0, shipping_cost: 0, platform: 'eBay', notes: ''
      });
    }
    setIsSaleModalOpen(true);
  };

  const openEditSaleModal = (sale) => {
    setEditingSale(sale);
    setSaleSourceItem(null);
    setDeductFromInventory(false);
    setSaleFormData({
      item_number: sale.item_number || '',
      item_name: sale.item_name || '',
      item_type: sale.item_type || 'SET',
      sale_date: sale.sale_date || '',
      sale_price: sale.sale_price || 0,
      cost_price: sale.cost_price || 0,
      platform_fees: sale.platform_fees || 0,
      shipping_cost: sale.shipping_cost || 0,
      platform: sale.platform || 'eBay',
      notes: sale.notes || ''
    });
    setIsSaleModalOpen(true);
  };

  const handleSaveSale = async (e) => {
    e.preventDefault();
    const payload = {
      item_number: saleFormData.item_number.trim(),
      item_name: saleFormData.item_name.trim(),
      item_type: saleFormData.item_type,
      sale_date: saleFormData.sale_date || new Date().toISOString().split('T')[0],
      sale_price: parseFloat(saleFormData.sale_price) || 0,
      cost_price: parseFloat(saleFormData.cost_price) || 0,
      platform_fees: parseFloat(saleFormData.platform_fees) || 0,
      shipping_cost: parseFloat(saleFormData.shipping_cost) || 0,
      platform: saleFormData.platform || 'eBay',
      notes: saleFormData.notes.trim() || null
    };

    if (editingSale) {
      const updatedItem = { ...editingSale, ...payload, _pendingSync: !navigator.onLine };
      const updatedList = sales.map(s => (s.id === editingSale.id ? updatedItem : s));
      setSales(updatedList);
      writeCache(CACHE_KEYS.sales, updatedList);
      setIsSaleModalOpen(false);

      if (editingSale.id < 0) {
        updateOfflineQueueByTempId(editingSale.id, payload, false);
        return;
      }
      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: `/sales/${editingSale.id}`, method: 'PUT', body: payload });
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/sales/${editingSale.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) await fetchSales();
        else enqueueOfflineAction({ endpoint: `/sales/${editingSale.id}`, method: 'PUT', body: payload });
      } catch {
        enqueueOfflineAction({ endpoint: `/sales/${editingSale.id}`, method: 'PUT', body: payload });
      }
    } else {
      const tempId = -(Date.now() + Math.random());
      const optimisticItem = { ...payload, id: tempId, created_at: new Date().toISOString(), _pendingSync: !navigator.onLine };
      const updatedList = [optimisticItem, ...sales];
      setSales(updatedList);
      writeCache(CACHE_KEYS.sales, updatedList);
      setIsSaleModalOpen(false);

      if (!navigator.onLine) {
        enqueueOfflineAction({ endpoint: '/sales', method: 'POST', tempId, body: payload });
      } else {
        try {
          const res = await fetch(`${API_BASE}/sales`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          if (res.ok) await fetchSales();
          else enqueueOfflineAction({ endpoint: '/sales', method: 'POST', tempId, body: payload });
        } catch {
          enqueueOfflineAction({ endpoint: '/sales', method: 'POST', tempId, body: payload });
        }
      }

      // Deduct 1 from inventory if requested
      if (deductFromInventory && saleSourceItem) {
        const currentQty = saleSourceItem.quantity || 1;
        if (saleFormData.item_type === 'MINIFIG') {
          if (currentQty <= 1) {
            const nextFigs = minifigs.filter(f => f.id !== saleSourceItem.id);
            setMinifigs(nextFigs);
            writeCache(CACHE_KEYS.minifigs, nextFigs);
            if (saleSourceItem.id > 0) {
              if (!navigator.onLine) enqueueOfflineAction({ endpoint: `/minifigs/${saleSourceItem.id}`, method: 'DELETE' });
              else fetch(`${API_BASE}/minifigs/${saleSourceItem.id}`, { method: 'DELETE' }).catch(() => {});
            }
          } else {
            const updatedFig = { ...saleSourceItem, quantity: currentQty - 1 };
            const nextFigs = minifigs.map(f => (f.id === saleSourceItem.id ? updatedFig : f));
            setMinifigs(nextFigs);
            writeCache(CACHE_KEYS.minifigs, nextFigs);
            if (saleSourceItem.id > 0) {
              const figBody = {
                fig_number: updatedFig.fig_number, fig_name: updatedFig.fig_name, theme: updatedFig.theme || null,
                quantity: updatedFig.quantity, condition: updatedFig.condition, purchase_price: updatedFig.purchase_price || 0,
                shelf_location: updatedFig.shelf_location || null, notes: updatedFig.notes || null, status: updatedFig.status || 'In Collection'
              };
              if (!navigator.onLine) enqueueOfflineAction({ endpoint: `/minifigs/${saleSourceItem.id}`, method: 'PUT', body: figBody });
              else fetch(`${API_BASE}/minifigs/${saleSourceItem.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(figBody) }).catch(() => {});
            }
          }
        } else {
          if (currentQty <= 1) {
            const nextSets = sets.filter(s => s.id !== saleSourceItem.id);
            setSets(nextSets);
            writeCache(CACHE_KEYS.sets, nextSets);
            if (saleSourceItem.id > 0) {
              if (!navigator.onLine) enqueueOfflineAction({ endpoint: `/sets/${saleSourceItem.id}`, method: 'DELETE' });
              else fetch(`${API_BASE}/sets/${saleSourceItem.id}`, { method: 'DELETE' }).catch(() => {});
            }
          } else {
            const updatedSet = { ...saleSourceItem, quantity: currentQty - 1 };
            const nextSets = sets.map(s => (s.id === saleSourceItem.id ? updatedSet : s));
            setSets(nextSets);
            writeCache(CACHE_KEYS.sets, nextSets);
            if (saleSourceItem.id > 0) {
              const setBody = {
                set_number: updatedSet.set_number, set_name: updatedSet.set_name, theme: updatedSet.theme || null,
                year_released: updatedSet.year_released || null, quantity: updatedSet.quantity, condition: updatedSet.condition,
                purchase_price: updatedSet.purchase_price || 0, retail_price: updatedSet.retail_price || 0,
                part_out_value: updatedSet.part_out_value || 0, purchase_dt: updatedSet.purchase_dt || null,
                new_shelf: updatedSet.new_shelf || null, item_notes: updatedSet.item_notes || null,
                store: updatedSet.store || null, polybag: updatedSet.polybag || 'No'
              };
              if (!navigator.onLine) enqueueOfflineAction({ endpoint: `/sets/${saleSourceItem.id}`, method: 'PUT', body: setBody });
              else fetch(`${API_BASE}/sets/${saleSourceItem.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(setBody) }).catch(() => {});
            }
          }
        }
      }
    }
  };

  const handleDeleteSale = async (sale) => {
    if (!window.confirm(`Delete sale record for ${sale.item_name}?`)) return;
    const updatedList = sales.filter(s => s.id !== sale.id);
    setSales(updatedList);
    writeCache(CACHE_KEYS.sales, updatedList);

    if (sale.id < 0) {
      updateOfflineQueueByTempId(sale.id, null, true);
      return;
    }
    if (!navigator.onLine) {
      enqueueOfflineAction({ endpoint: `/sales/${sale.id}`, method: 'DELETE' });
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/sales/${sale.id}`, { method: 'DELETE' });
      if (!res.ok) enqueueOfflineAction({ endpoint: `/sales/${sale.id}`, method: 'DELETE' });
    } catch {
      enqueueOfflineAction({ endpoint: `/sales/${sale.id}`, method: 'DELETE' });
    }
  };

  // --- AI IMAGE SCANNER ---
  const handleScanImageChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => setPreviewImage(ev.target.result);
    reader.readAsDataURL(file);
  };

  const handleAnalyzeImage = async () => {
    if (!previewImage) return;
    setIsAnalyzing(true);
    try {
      const res = await fetch(`${API_BASE}/identify-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: previewImage })
      });
      if (res.ok) {
        const result = await res.json();
        setIsScanModalOpen(false);
        setPreviewImage(null);
        if (result.type === 'MINIFIG') {
          setEditingFig(null);
          setFigFormData({
            fig_number: result.number || '',
            fig_name: result.name || '',
            theme: result.theme || '',
            quantity: 1,
            condition: 'Used',
            purchase_price: 0,
            shelf_location: '',
            notes: 'Identified via AI Camera',
            status: 'In Collection'
          });
          setIsFigModalOpen(true);
        } else {
          setEditingSet(null);
          setFormData({
            set_number: result.number || '',
            set_name: result.name || '',
            theme: result.theme || '',
            year_released: result.year_released || '',
            quantity: 1,
            condition: 'New',
            has_box: 'Yes',
            purchase_price: 0,
            retail_price: result.retail_price || 0,
            part_out_value: result.part_out_value || 0,
            purchase_dt: new Date().toISOString().split('T')[0],
            new_shelf: '',
            item_notes: 'Identified via AI Camera',
            store: '',
            polybag: 'No'
          });
          setIsModalOpen(true);
        }
      } else {
        alert("Could not identify LEGO item from image.");
      }
    } catch (err) {
      alert("Image analysis requires an internet connection.");
    } finally {
      setIsAnalyzing(false);
    }
  };

  // --- DERIVED FILTERED & SORTED LISTS ---
  const setThemes = Array.from(new Set(sets.map(s => String(s.theme || '').trim()).filter(Boolean))).sort();
  const figThemes = Array.from(new Set(minifigs.map(f => String(f.theme || '').trim()).filter(Boolean))).sort();

  const filteredSets = sets
    .filter(s => {
      if (filterPolybag !== 'ALL' && (s.polybag || 'No') !== filterPolybag) return false;
      if (filterSetTheme !== 'ALL' && String(s.theme || '').trim() !== filterSetTheme) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${s.set_number} ${s.set_name} ${s.theme || ''} ${s.new_shelf || ''} ${s.store || ''} ${s.item_notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      let valA, valB;
      if (sortField === 'date_added') {
        valA = getDateAddedRank(a);
        valB = getDateAddedRank(b);
      } else if (sortField === 'set_number') {
        valA = String(a.set_number || '');
        valB = String(b.set_number || '');
      } else if (sortField === 'set_name') {
        valA = String(a.set_name || '').toLowerCase();
        valB = String(b.set_name || '').toLowerCase();
      } else if (sortField === 'year_released') {
        valA = Number(a.year_released) || 0;
        valB = Number(b.year_released) || 0;
      } else if (sortField === 'retail_price') {
        valA = Number(a.retail_price) || 0;
        valB = Number(b.retail_price) || 0;
      } else if (sortField === 'part_out_value') {
        valA = Number(a.part_out_value) || 0;
        valB = Number(b.part_out_value) || 0;
      } else {
        valA = getDateAddedRank(a);
        valB = getDateAddedRank(b);
      }
      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

  const filteredMinifigs = minifigs
    .filter(f => {
      if (minifigStatusFilter !== 'ALL' && (f.status || 'In Collection') !== minifigStatusFilter) return false;
      if (filterFigTheme !== 'ALL' && String(f.theme || '').trim() !== filterFigTheme) return false;
      if (minifigSearchQuery.trim()) {
        const q = minifigSearchQuery.toLowerCase();
        const hay = `${f.fig_number} ${f.fig_name} ${f.theme || ''} ${f.shelf_location || ''} ${f.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => getDateAddedRank(b) - getDateAddedRank(a));

  const filteredWishlist = wishlist
    .filter(w => {
      if (!wishlistSearchQuery.trim()) return true;
      const q = wishlistSearchQuery.toLowerCase();
      return `${w.item_number} ${w.item_name} ${w.notes || ''}`.toLowerCase().includes(q);
    })
    .sort((a, b) => getDateAddedRank(b) - getDateAddedRank(a));

  const filteredSales = sales
    .filter(s => {
      if (!salesSearchQuery.trim()) return true;
      const q = salesSearchQuery.toLowerCase();
      return `${s.item_number} ${s.item_name} ${s.platform || ''} ${s.notes || ''}`.toLowerCase().includes(q);
    })
    .sort((a, b) => String(b.sale_date || '').localeCompare(String(a.sale_date || '')));

  // Portfolio Metrics
  const totalSetsQty = sets.reduce((acc, s) => acc + (Number(s.quantity) || 1), 0);
  const totalSetsCost = sets.reduce((acc, s) => acc + (Number(s.purchase_price) || 0) * (Number(s.quantity) || 1), 0);
  const totalSetsRetail = sets.reduce((acc, s) => acc + (Number(s.retail_price) || 0) * (Number(s.quantity) || 1), 0);
  const totalSetsPartOut = sets.reduce((acc, s) => acc + (Number(s.part_out_value) || 0) * (Number(s.quantity) || 1), 0);
  const totalFigsQty = minifigs.reduce((acc, f) => acc + (Number(f.quantity) || 1), 0);
  const totalSalesRevenue = sales.reduce((acc, s) => acc + (Number(s.sale_price) || 0), 0);
  const totalSalesNetProfit = sales.reduce(
    (acc, s) => acc + ((Number(s.sale_price) || 0) - (Number(s.cost_price) || 0) - (Number(s.platform_fees) || 0) - (Number(s.shipping_cost) || 0)),
    0
  );

  return (
    <div className="app-container">
      {/* HEADER */}
      <header className="app-header">
        <div className="header-left">
          <h1>🧱 LEGO Inventory &amp; Part-Out Tracker</h1>
          <div className="status-bar">
            <span className={`badge ${isOnline ? 'badge-online' : 'badge-offline'}`}>
              {isOnline ? '🟢 Online' : '🔴 Offline Mode'}
            </span>
            {pendingQueue.length > 0 && (
              <span className="badge badge-warning">⏳ {pendingQueue.length} Pending Sync</span>
            )}
            {lastCachedTime && <span className="cache-time">Cached: {lastCachedTime}</span>}
          </div>
        </div>
        <div className="header-actions">
          <button className="btn btn-secondary" onClick={() => setIsScanModalOpen(true)}>📷 AI Scan</button>
          <button className="btn btn-secondary" onClick={handleOpenImportModal}>📥 Import CSV</button>
          <button className="btn btn-primary" onClick={handleSync}>🔄 Sync BrickLink</button>
        </div>
      </header>

      {syncStatus && (
        <div className="sync-banner">
          <span>{syncStatus}</span>
          <button className="btn-close-banner" onClick={() => setSyncStatus('')}>✕</button>
        </div>
      )}

      {/* SUMMARY METRICS */}
      <section className="metrics-grid">
        <div className="metric-card">
          <div className="metric-label">Sets Owned</div>
          <div className="metric-value">{totalSetsQty} <small>({sets.length} unique)</small></div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Sets Cost Basis</div>
          <div className="metric-value">${totalSetsCost.toFixed(2)}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Total MSRP Value</div>
          <div className="metric-value">${totalSetsRetail.toFixed(2)}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Est. Part-Out Value</div>
          <div className="metric-value text-green">${totalSetsPartOut.toFixed(2)}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Minifigs Owned</div>
          <div className="metric-value">{totalFigsQty}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Net Sales Profit</div>
          <div className={`metric-value ${totalSalesNetProfit >= 0 ? 'text-green' : 'text-red'}`}>
            ${totalSalesNetProfit.toFixed(2)} <small>(Rev: ${totalSalesRevenue.toFixed(2)})</small>
          </div>
        </div>
      </section>

      {/* NAVIGATION TABS */}
      <nav className="tabs-nav">
        <button className={`tab-btn ${activeTab === 'sets' ? 'active' : ''}`} onClick={() => setActiveTab('sets')}>
          📦 Sets ({sets.length})
        </button>
        <button className={`tab-btn ${activeTab === 'minifigs' ? 'active' : ''}`} onClick={() => setActiveTab('minifigs')}>
          🧍 Minifigs ({minifigs.length})
        </button>
        <button className={`tab-btn ${activeTab === 'wishlist' ? 'active' : ''}`} onClick={() => setActiveTab('wishlist')}>
          ⭐ Wishlist ({wishlist.length})
        </button>
        <button className={`tab-btn ${activeTab === 'sales' ? 'active' : ''}`} onClick={() => setActiveTab('sales')}>
          💰 Sales Ledger ({sales.length})
        </button>
      </nav>

      {/* TAB 1: SETS */}
      {activeTab === 'sets' && (
        <div className="tab-content">
          <div className="toolbar">
            <input
              type="text"
              className="search-input"
              placeholder="Search set #, name, theme, shelf, store..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select className="filter-select" value={filterSetTheme} onChange={(e) => setFilterSetTheme(e.target.value)}>
              <option value="ALL">All Themes</option>
              {setThemes.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <select className="filter-select" value={filterPolybag} onChange={(e) => setFilterPolybag(e.target.value)}>
              <option value="ALL">Sets &amp; Polybags</option>
              <option value="No">Boxed Sets Only</option>
              <option value="Yes">Polybags Only</option>
            </select>
            <select className="filter-select" value={sortField} onChange={(e) => handleSort(e.target.value)}>
              <option value="date_added">Sort: Date Added</option>
              <option value="set_number">Sort: Set #</option>
              <option value="set_name">Sort: Name</option>
              <option value="year_released">Sort: Year</option>
              <option value="retail_price">Sort: MSRP</option>
              <option value="part_out_value">Sort: Part-Out Value</option>
            </select>
            <button className="btn btn-secondary" onClick={() => setSortOrder(o => o === 'asc' ? 'desc' : 'asc')}>
              {sortOrder === 'asc' ? '⬆️ Asc' : '⬇️ Desc'}
            </button>
            <button className="btn btn-secondary" onClick={() => exportToCSV(filteredSets, 'sets_inventory.csv')}>
              📤 Export CSV
            </button>
            <button className="btn btn-primary" onClick={openAddSetModal}>+ Add Set</button>
          </div>

          {loadingSets ? (
            <p className="loading-text">Loading sets...</p>
          ) : filteredSets.length === 0 ? (
            <p className="empty-text">No LEGO sets found. Click "+ Add Set" or import a CSV.</p>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Image</th>
                    <th onClick={() => handleSort('set_number')} className="sortable">Set #</th>
                    <th onClick={() => handleSort('set_name')} className="sortable">Name / Theme</th>
                    <th onClick={() => handleSort('year_released')} className="sortable">Year</th>
                    <th>Qty / Cond</th>
                    <th>Cost</th>
                    <th onClick={() => handleSort('retail_price')} className="sortable">MSRP</th>
                    <th onClick={() => handleSort('part_out_value')} className="sortable">Part-Out</th>
                    <th>Shelf</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSets.map(item => {
                    const { hasBox, cleanNotes } = parseSetBoxInfo(item);
                    const imgUrl = formatImageUrl(item.image_url, item.set_number, false);
                    const povSpread = (Number(item.part_out_value) || 0) - (Number(item.purchase_price) || 0);
                    return (
                      <tr key={item.id} className={item._pendingSync ? 'row-pending' : ''}>
                        <td>
                          <img
                            src={imgUrl}
                            alt={item.set_number}
                            className="thumb-img"
                            onClick={() => setZoomedImageUrl(imgUrl)}
                            onError={(e) => { e.target.style.display = 'none'; }}
                          />
                        </td>
                        <td>
                          <strong>{item.set_number}</strong>
                          <div className="ext-links">
                            <a href={getBrickLinkCatalogUrl(item.set_number, false)} target="_blank" rel="noreferrer">BL</a>
                            {' · '}
                            <a href={getBrickLinkPartOutUrl(item.set_number, item.condition)} target="_blank" rel="noreferrer">POV</a>
                          </div>
                        </td>
                        <td>
                          <div className="item-title-link" onClick={() => setDetailItem({ type: 'SET', data: item })}>
                            {item.set_name}
                          </div>
                          <div className="sub-meta">
                            {item.theme && <span className="tag">{item.theme}</span>}
                            {item.polybag === 'Yes' && <span className="tag tag-poly">Polybag</span>}
                            {hasBox === 'Yes' && <span className="tag tag-box">Box</span>}
                            {cleanNotes && <span className="note-preview"> · {cleanNotes}</span>}
                          </div>
                        </td>
                        <td>{item.year_released > 0 ? item.year_released : '—'}</td>
                        <td>
                          <strong>{item.quantity}x</strong> · {item.condition}
                        </td>
                        <td>${(Number(item.purchase_price) || 0).toFixed(2)}</td>
                        <td>${(Number(item.retail_price) || 0).toFixed(2)}</td>
                        <td>
                          <strong>${(Number(item.part_out_value) || 0).toFixed(2)}</strong>
                          {Number(item.part_out_value) > 0 && (
                            <div className={`sub-meta ${povSpread >= 0 ? 'text-green' : 'text-red'}`}>
                              {povSpread >= 0 ? '+' : ''}${povSpread.toFixed(2)}
                            </div>
                          )}
                        </td>
                        <td>{item.new_shelf || '—'}</td>
                        <td className="action-cell">
                          <button className="btn-icon" title="Record Sale" onClick={() => openAddSaleModal(item, 'SET')}>💰</button>
                          <button className="btn-icon" title="Edit" onClick={() => openEditSetModal(item)}>✏️</button>
                          <button className="btn-icon" title="Delete" onClick={() => handleDeleteSet(item)}>🗑️</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MINIFIGS */}
      {activeTab === 'minifigs' && (
        <div className="tab-content">
          <div className="toolbar">
            <input
              type="text"
              className="search-input"
              placeholder="Search fig #, name, theme, shelf..."
              value={minifigSearchQuery}
              onChange={(e) => setMinifigSearchQuery(e.target.value)}
            />
            <select className="filter-select" value={filterFigTheme} onChange={(e) => setFilterFigTheme(e.target.value)}>
              <option value="ALL">All Themes</option>
              {figThemes.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <select className="filter-select" value={minifigStatusFilter} onChange={(e) => setMinifigStatusFilter(e.target.value)}>
              <option value="ALL">All Statuses</option>
              <option value="In Collection">In Collection</option>
              <option value="For Sale">For Sale</option>
              <option value="Listed">Listed</option>
            </select>
            <button className="btn btn-secondary" onClick={() => exportToCSV(filteredMinifigs, 'minifigs_inventory.csv')}>
              📤 Export CSV
            </button>
            <button className="btn btn-primary" onClick={openAddFigModal}>+ Add Minifig</button>
          </div>

          {loadingMinifigs ? (
            <p className="loading-text">Loading minifigures...</p>
          ) : filteredMinifigs.length === 0 ? (
            <p className="empty-text">No minifigures found.</p>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Image</th>
                    <th>Fig #</th>
                    <th>Name / Theme</th>
                    <th>Qty / Cond</th>
                    <th>Cost</th>
                    <th>Status</th>
                    <th>Location</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMinifigs.map(fig => {
                    const imgUrl = formatImageUrl(fig.image_url, fig.fig_number, true);
                    return (
                      <tr key={fig.id} className={fig._pendingSync ? 'row-pending' : ''}>
                        <td>
                          <img
                            src={imgUrl}
                            alt={fig.fig_number}
                            className="thumb-img"
                            onClick={() => setZoomedImageUrl(imgUrl)}
                            onError={(e) => { e.target.style.display = 'none'; }}
                          />
                        </td>
                        <td>
                          <strong>{fig.fig_number}</strong>
                          <div className="ext-links">
                            <a href={getBrickLinkCatalogUrl(fig.fig_number, true)} target="_blank" rel="noreferrer">BL</a>
                          </div>
                        </td>
                        <td>
                          <div className="item-title-link" onClick={() => setDetailItem({ type: 'MINIFIG', data: fig })}>
                            {fig.fig_name}
                          </div>
                          {fig.theme && <span className="tag">{fig.theme}</span>}
                        </td>
                        <td><strong>{fig.quantity}x</strong> · {fig.condition}</td>
                        <td>${(Number(fig.purchase_price) || 0).toFixed(2)}</td>
                        <td><span className="tag">{fig.status || 'In Collection'}</span></td>
                        <td>{fig.shelf_location || '—'}</td>
                        <td className="action-cell">
                          <button className="btn-icon" title="Record Sale" onClick={() => openAddSaleModal(fig, 'MINIFIG')}>💰</button>
                          <button className="btn-icon" title="Edit" onClick={() => openEditFigModal(fig)}>✏️</button>
                          <button className="btn-icon" title="Delete" onClick={() => handleDeleteFig(fig)}>🗑️</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: WISHLIST */}
      {activeTab === 'wishlist' && (
        <div className="tab-content">
          <div className="toolbar">
            <input
              type="text"
              className="search-input"
              placeholder="Search wishlist item #, name, notes..."
              value={wishlistSearchQuery}
              onChange={(e) => setWishlistSearchQuery(e.target.value)}
            />
            <button className="btn btn-secondary" onClick={() => exportToCSV(filteredWishlist, 'wishlist_export.csv')}>
              📤 Export CSV
            </button>
            <button className="btn btn-primary" onClick={openAddWishModal}>+ Add Wishlist Item</button>
          </div>

          {loadingWishlist ? (
            <p className="loading-text">Loading wishlist...</p>
          ) : filteredWishlist.length === 0 ? (
            <p className="empty-text">Your wishlist is empty.</p>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Image</th>
                    <th>Item #</th>
                    <th>Name</th>
                    <th>Type</th>
                    <th>Target Price</th>
                    <th>Priority</th>
                    <th>Notes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredWishlist.map(w => {
                    const isFig = w.item_type === 'MINIFIG';
                    const imgUrl = formatImageUrl(null, w.item_number, isFig);
                    return (
                      <tr key={w.id} className={w._pendingSync ? 'row-pending' : ''}>
                        <td>
                          <img
                            src={imgUrl}
                            alt={w.item_number}
                            className="thumb-img"
                            onClick={() => setZoomedImageUrl(imgUrl)}
                            onError={(e) => { e.target.style.display = 'none'; }}
                          />
                        </td>
                        <td>
                          <strong>{w.item_number}</strong>
                          <div className="ext-links">
                            <a href={getBrickLinkCatalogUrl(w.item_number, isFig)} target="_blank" rel="noreferrer">BL</a>
                          </div>
                        </td>
                        <td><strong>{w.item_name}</strong></td>
                        <td><span className="tag">{w.item_type}</span></td>
                        <td>${(Number(w.target_price) || 0).toFixed(2)}</td>
                        <td><span className={`tag priority-${(w.priority || 'Medium').toLowerCase()}`}>{w.priority}</span></td>
                        <td>{w.notes || '—'}</td>
                        <td className="action-cell">
                          <button className="btn-icon" title="Move to Inventory" onClick={() => handleMoveWishToInventory(w)}>📦</button>
                          <button className="btn-icon" title="Edit" onClick={() => openEditWishModal(w)}>✏️</button>
                          <button className="btn-icon" title="Delete" onClick={() => handleDeleteWish(w)}>🗑️</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SALES LEDGER */}
      {activeTab === 'sales' && (
        <div className="tab-content">
          <div className="toolbar">
            <input
              type="text"
              className="search-input"
              placeholder="Search sold item #, name, platform..."
              value={salesSearchQuery}
              onChange={(e) => setSalesSearchQuery(e.target.value)}
            />
            <button className="btn btn-secondary" onClick={() => exportToCSV(filteredSales, 'sales_ledger.csv')}>
              📤 Export CSV
            </button>
            <button className="btn btn-primary" onClick={() => openAddSaleModal(null)}>+ Record Sale</button>
          </div>

          {loadingSales ? (
            <p className="loading-text">Loading sales...</p>
          ) : filteredSales.length === 0 ? (
            <p className="empty-text">No sales recorded yet.</p>
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Item #</th>
                    <th>Name</th>
                    <th>Platform</th>
                    <th>Sold Price</th>
                    <th>Cost + Fees/Ship</th>
                    <th>Net Profit</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSales.map(sale => {
                    const totalDeductions = (Number(sale.cost_price) || 0) + (Number(sale.platform_fees) || 0) + (Number(sale.shipping_cost) || 0);
                    const net = (Number(sale.sale_price) || 0) - totalDeductions;
                    return (
                      <tr key={sale.id} className={sale._pendingSync ? 'row-pending' : ''}>
                        <td>{sale.sale_date}</td>
                        <td><strong>{sale.item_number}</strong></td>
                        <td>{sale.item_name}</td>
                        <td><span className="tag">{sale.platform}</span></td>
                        <td>${(Number(sale.sale_price) || 0).toFixed(2)}</td>
                        <td>${totalDeductions.toFixed(2)}</td>
                        <td className={net >= 0 ? 'text-green' : 'text-red'}>
                          <strong>{net >= 0 ? '+' : ''}${net.toFixed(2)}</strong>
                        </td>
                        <td className="action-cell">
                          <button className="btn-icon" title="Edit" onClick={() => openEditSaleModal(sale)}>✏️</button>
                          <button className="btn-icon" title="Delete" onClick={() => handleDeleteSale(sale)}>🗑️</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* MODAL: ADD / EDIT SET */}
      {isModalOpen && (
        <div className="modal-overlay" onClick={() => setIsModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>{editingSet ? 'Edit LEGO Set' : 'Add LEGO Set'}</h2>
            <form onSubmit={handleSaveSet} className="modal-form">
              <div className="form-row">
                <label>Set Number *
                  <div className="input-with-btn">
                    <input
                      required
                      value={formData.set_number}
                      onChange={(e) => setFormData({ ...formData, set_number: e.target.value })}
                      placeholder="e.g. 75192"
                    />
                    <button type="button" className="btn btn-secondary" onClick={() => handleLookupSet()} disabled={isLookingUpSet}>
                      {isLookingUpSet ? '...' : '🔍 Lookup'}
                    </button>
                  </div>
                </label>
                <label>Condition
                  <select
                    value={formData.condition}
                    onChange={(e) => setFormData({ ...formData, condition: e.target.value })}
                  >
                    <option value="New">New</option>
                    <option value="Used">Used</option>
                  </select>
                </label>
              </div>

              <label>Set Name *
                <input
                  required
                  value={formData.set_name}
                  onChange={(e) => setFormData({ ...formData, set_name: e.target.value })}
                  placeholder="Set title"
                />
              </label>

              <div className="form-row">
                <label>Theme
                  <input
                    value={formData.theme}
                    onChange={(e) => setFormData({ ...formData, theme: e.target.value })}
                    placeholder="e.g. Star Wars"
                  />
                </label>
                <label>Year Released
                  <input
                    type="number"
                    value={formData.year_released}
                    onChange={(e) => setFormData({ ...formData, year_released: e.target.value })}
                    placeholder="2024"
                  />
                </label>
              </div>

              <div className="form-row">
                <label>Quantity
                  <input
                    type="number"
                    min="1"
                    value={formData.quantity}
                    onChange={(e) => setFormData({ ...formData, quantity: e.target.value })}
                  />
                </label>
                <label>Has Box?
                  <select
                    value={formData.has_box}
                    onChange={(e) => setFormData({ ...formData, has_box: e.target.value })}
                  >
                    <option value="">Unspecified</option>
                    <option value="Yes">Yes</option>
                    <option value="No">No</option>
                  </select>
                </label>
                <label>Polybag?
                  <select
                    value={formData.polybag}
                    onChange={(e) => setFormData({ ...formData, polybag: e.target.value })}
                  >
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </select>
                </label>
              </div>

              <div className="form-row">
                <label>Purchase Price ($)
                  <input
                    type="number"
                    step="0.01"
                    value={formData.purchase_price}
                    onChange={(e) => setFormData({ ...formData, purchase_price: e.target.value })}
                  />
                </label>
                <label>Retail / MSRP ($)
                  <input
                    type="number"
                    step="0.01"
                    value={formData.retail_price}
                    onChange={(e) => setFormData({ ...formData, retail_price: e.target.value })}
                  />
                </label>
                <label>Part-Out Value ($)
                  <input
                    type="number"
                    step="0.01"
                    value={formData.part_out_value}
                    onChange={(e) => setFormData({ ...formData, part_out_value: e.target.value })}
                  />
                </label>
              </div>

              <div className="form-row">
                <label>Purchase Date
                  <input
                    type="date"
                    value={formData.purchase_dt}
                    onChange={(e) => setFormData({ ...formData, purchase_dt: e.target.value })}
                  />
                </label>
                <label>Shelf Location
                  <input
                    value={formData.new_shelf}
                    onChange={(e) => setFormData({ ...formData, new_shelf: e.target.value })}
                    placeholder="e.g. Shelf A2"
                  />
                </label>
                <label>Store / Source
                  <input
                    value={formData.store}
                    onChange={(e) => setFormData({ ...formData, store: e.target.value })}
                    placeholder="e.g. LEGO Store"
                  />
                </label>
              </div>

              <label>Notes
                <textarea
                  rows="2"
                  value={formData.item_notes}
                  onChange={(e) => setFormData({ ...formData, item_notes: e.target.value })}
                />
              </label>

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setIsModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Set</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT MINIFIG */}
      {isFigModalOpen && (
        <div className="modal-overlay" onClick={() => setIsFigModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>{editingFig ? 'Edit Minifigure' : 'Add Minifigure'}</h2>
            <form onSubmit={handleSaveFig} className="modal-form">
              <div className="form-row">
                <label>Fig Number *
                  <div className="input-with-btn">
                    <input
                      required
                      value={figFormData.fig_number}
                      onChange={(e) => setFigFormData({ ...figFormData, fig_number: e.target.value })}
                      placeholder="e.g. sw0001a"
                    />
                    <button type="button" className="btn btn-secondary" onClick={() => handleLookupFig()} disabled={isLookingUpFig}>
                      {isLookingUpFig ? '...' : '🔍 Lookup'}
                    </button>
                  </div>
                </label>
                <label>Condition
                  <select
                    value={figFormData.condition}
                    onChange={(e) => setFigFormData({ ...figFormData, condition: e.target.value })}
                  >
                    <option value="New">New</option>
                    <option value="Used">Used</option>
                  </select>
                </label>
              </div>

              <label>Minifigure Name *
                <input
                  required
                  value={figFormData.fig_name}
                  onChange={(e) => setFigFormData({ ...figFormData, fig_name: e.target.value })}
                />
              </label>

              <div className="form-row">
                <label>Theme
                  <input
                    value={figFormData.theme}
                    onChange={(e) => setFigFormData({ ...figFormData, theme: e.target.value })}
                  />
                </label>
                <label>Quantity
                  <input
                    type="number"
                    min="1"
                    value={figFormData.quantity}
                    onChange={(e) => setFigFormData({ ...figFormData, quantity: e.target.value })}
                  />
                </label>
                <label>Status
                  <select
                    value={figFormData.status}
                    onChange={(e) => setFigFormData({ ...figFormData, status: e.target.value })}
                  >
                    <option value="In Collection">In Collection</option>
                    <option value="For Sale">For Sale</option>
                    <option value="Listed">Listed</option>
                  </select>
                </label>
              </div>

              <div className="form-row">
                <label>Purchase Price ($)
                  <input
                    type="number"
                    step="0.01"
                    value={figFormData.purchase_price}
                    onChange={(e) => setFigFormData({ ...figFormData, purchase_price: e.target.value })}
                  />
                </label>
                <label>Shelf / Case Location
                  <input
                    value={figFormData.shelf_location}
                    onChange={(e) => setFigFormData({ ...figFormData, shelf_location: e.target.value })}
                  />
                </label>
              </div>

              <label>Notes
                <textarea
                  rows="2"
                  value={figFormData.notes}
                  onChange={(e) => setFigFormData({ ...figFormData, notes: e.target.value })}
                />
              </label>

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setIsFigModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Minifig</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: WISHLIST */}
      {isWishModalOpen && (
        <div className="modal-overlay" onClick={() => setIsWishModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>{editingWish ? 'Edit Wishlist Item' : 'Add Wishlist Item'}</h2>
            <form onSubmit={handleSaveWish} className="modal-form">
              <div className="form-row">
                <label>Type
                  <select
                    value={wishFormData.item_type}
                    onChange={(e) => setWishFormData({ ...wishFormData, item_type: e.target.value })}
                  >
                    <option value="SET">SET</option>
                    <option value="MINIFIG">MINIFIG</option>
                  </select>
                </label>
                <label>Item Number *
                  <div className="input-with-btn">
                    <input
                      required
                      value={wishFormData.item_number}
                      onChange={(e) => setWishFormData({ ...wishFormData, item_number: e.target.value })}
                    />
                    <button type="button" className="btn btn-secondary" onClick={handleLookupWish} disabled={isLookingUpWish}>
                      {isLookingUpWish ? '...' : '🔍'}
                    </button>
                  </div>
                </label>
              </div>
              <label>Item Name *
                <input
                  required
                  value={wishFormData.item_name}
                  onChange={(e) => setWishFormData({ ...wishFormData, item_name: e.target.value })}
                />
              </label>
              <div className="form-row">
                <label>Target Price ($)
                  <input
                    type="number"
                    step="0.01"
                    value={wishFormData.target_price}
                    onChange={(e) => setWishFormData({ ...wishFormData, target_price: e.target.value })}
                  />
                </label>
                <label>Priority
                  <select
                    value={wishFormData.priority}
                    onChange={(e) => setWishFormData({ ...wishFormData, priority: e.target.value })}
                  >
                    <option value="High">High</option>
                    <option value="Medium">Medium</option>
                    <option value="Low">Low</option>
                  </select>
                </label>
              </div>
              <label>Notes
                <textarea
                  rows="2"
                  value={wishFormData.notes}
                  onChange={(e) => setWishFormData({ ...wishFormData, notes: e.target.value })}
                />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setIsWishModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RECORD / EDIT SALE */}
      {isSaleModalOpen && (
        <div className="modal-overlay" onClick={() => setIsSaleModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>{editingSale ? 'Edit Sale' : 'Record Sale'}</h2>
            <form onSubmit={handleSaveSale} className="modal-form">
              <div className="form-row">
                <label>Item Number *
                  <input
                    required
                    value={saleFormData.item_number}
                    onChange={(e) => setSaleFormData({ ...saleFormData, item_number: e.target.value })}
                  />
                </label>
                <label>Type
                  <select
                    value={saleFormData.item_type}
                    onChange={(e) => setSaleFormData({ ...saleFormData, item_type: e.target.value })}
                  >
                    <option value="SET">SET</option>
                    <option value="MINIFIG">MINIFIG</option>
                  </select>
                </label>
              </div>
              <label>Item Name *
                <input
                  required
                  value={saleFormData.item_name}
                  onChange={(e) => setSaleFormData({ ...saleFormData, item_name: e.target.value })}
                />
              </label>
              <div className="form-row">
                <label>Sale Date
                  <input
                    type="date"
                    value={saleFormData.sale_date}
                    onChange={(e) => setSaleFormData({ ...saleFormData, sale_date: e.target.value })}
                  />
                </label>
                <label>Platform
                  <select
                    value={saleFormData.platform}
                    onChange={(e) => setSaleFormData({ ...saleFormData, platform: e.target.value })}
                  >
                    <option value="eBay">eBay</option>
                    <option value="BrickLink">BrickLink</option>
                    <option value="Facebook Marketplace">Facebook Marketplace</option>
                    <option value="Mercari">Mercari</option>
                    <option value="Whatnot">Whatnot</option>
                    <option value="Local / Cash">Local / Cash</option>
                  </select>
                </label>
              </div>
              <div className="form-row">
                <label>Sale Price ($)
                  <input
                    type="number"
                    step="0.01"
                    value={saleFormData.sale_price}
                    onChange={(e) => setSaleFormData({ ...saleFormData, sale_price: e.target.value })}
                  />
                </label>
                <label>Cost Basis ($)
                  <input
                    type="number"
                    step="0.01"
                    value={saleFormData.cost_price}
                    onChange={(e) => setSaleFormData({ ...saleFormData, cost_price: e.target.value })}
                  />
                </label>
              </div>
              <div className="form-row">
                <label>Platform Fees ($)
                  <input
                    type="number"
                    step="0.01"
                    value={saleFormData.platform_fees}
                    onChange={(e) => setSaleFormData({ ...saleFormData, platform_fees: e.target.value })}
                  />
                </label>
                <label>Shipping Cost ($)
                  <input
                    type="number"
                    step="0.01"
                    value={saleFormData.shipping_cost}
                    onChange={(e) => setSaleFormData({ ...saleFormData, shipping_cost: e.target.value })}
                  />
                </label>
              </div>
              {saleSourceItem && !editingSale && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={deductFromInventory}
                    onChange={(e) => setDeductFromInventory(e.target.checked)}
                  />
                  Deduct 1 unit from inventory automatically
                </label>
              )}
              <label>Notes
                <textarea
                  rows="2"
                  value={saleFormData.notes}
                  onChange={(e) => setSaleFormData({ ...saleFormData, notes: e.target.value })}
                />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setIsSaleModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Sale</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CSV IMPORT */}
      {isImportModalOpen && (
        <div className="modal-overlay" onClick={() => setIsImportModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>📥 Import CSV Data</h2>
            <div className="modal-form">
              <div className="form-row">
                <label>Import Into
                  <select value={importTargetType} onChange={(e) => handleImportTargetChange(e.target.value)}>
                    <option value="SETS">Sets Inventory</option>
                    <option value="MINIFIGS">Minifigures</option>
                    <option value="WISHLIST">Wishlist</option>
                    <option value="SALES">Sales Ledger</option>
                  </select>
                </label>
                <label>Duplicate Handling
                  <select value={importDuplicateMode} onChange={(e) => setImportDuplicateMode(e.target.value)}>
                    <option value="ADD_QTY">Merge / Add Quantity</option>
                    <option value="SEPARATE">Add as Separate Row</option>
                    <option value="SKIP">Skip Duplicates</option>
                  </select>
                </label>
              </div>

              <div className="form-row">
                <input ref={csvFileInputRef} type="file" accept=".csv,text/csv" onChange={handleCsvFileSelected} />
                <button type="button" className="btn btn-secondary" onClick={handleDownloadSampleCsv}>
                  📄 Sample CSV
                </button>
              </div>

              {importFileName && (
                <div className="import-preview-box">
                  <p>
                    File: <strong>{importFileName}</strong> — Ready to import{' '}
                    <strong>{importParsedRows.length}</strong> row(s)
                    {importSkippedCount > 0 ? ` (${importSkippedCount} invalid skipped)` : ''}.
                  </p>
                </div>
              )}

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setIsImportModalOpen(false)}>Cancel</button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!importParsedRows.length || isImportingCsv}
                  onClick={handleConfirmCsvImport}
                >
                  {isImportingCsv ? 'Importing...' : `Import ${importParsedRows.length} Row(s)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: AI SCANNER */}
      {isScanModalOpen && (
        <div className="modal-overlay" onClick={() => setIsScanModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>📷 AI LEGO Identifier</h2>
            <p className="sub-meta">Upload or snap a photo of a LEGO box, set, or minifigure.</p>
            <input ref={fileInputRef} type="file" accept="image/*" capture="environment" onChange={handleScanImageChange} />
            {previewImage && (
              <div className="scan-preview">
                <img src={previewImage} alt="Preview" />
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setIsScanModalOpen(false)}>Cancel</button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!previewImage || isAnalyzing}
                onClick={handleAnalyzeImage}
              >
                {isAnalyzing ? 'Analyzing...' : 'Identify Item'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ITEM DETAIL SHEET */}
      {detailItem && (
        <div className="modal-overlay" onClick={() => setDetailItem(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2>
              {detailItem.type === 'SET'
                ? `${detailItem.data.set_number} — ${detailItem.data.set_name}`
                : `${detailItem.data.fig_number} — ${detailItem.data.fig_name}`}
            </h2>
            <pre className="detail-json">{JSON.stringify(detailItem.data, null, 2)}</pre>
            <div className="modal-actions">
              <button className="btn btn-primary" onClick={() => setDetailItem(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* LIGHTBOX: ZOOMED IMAGE */}
      {zoomedImageUrl && (
        <div className="modal-overlay" onClick={() => setZoomedImageUrl(null)}>
          <div className="lightbox-box" onClick={(e) => e.stopPropagation()}>
            <img src={zoomedImageUrl} alt="Zoomed LEGO item" />
            <button className="btn btn-secondary" onClick={() => setZoomedImageUrl(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
