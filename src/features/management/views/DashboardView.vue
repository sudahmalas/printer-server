<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useManagementStore } from '../store/managementStore';
import { Plus, Trash2, Save, Loader2, Radio, Printer, RefreshCw, ChevronDown } from 'lucide-vue-next';
import Button from '../../../components/ui/Button.vue';
import Select from '../../../components/ui/Select.vue';
import Card from '../../../components/ui/Card.vue';

const store = useManagementStore();

const openCategoryRowIdx = ref<number | null>(null);
const containerRef = ref<HTMLElement | null>(null);

interface CategoryDropdownItem {
  code: string;
  title: string;
  subtitle: string;
}

const categoryDropdownOptions = computed<CategoryDropdownItem[]>(() => {
  const opts: CategoryDropdownItem[] = [
    {
      code: 'Default',
      title: 'Default',
      subtitle: 'Semua cetakan yang belum dipetakan secara khusus',
    },
  ];

  for (const cat of store.serverCategories || []) {
    if (!cat?.code) continue;
    const sizeText =
      cat.lebar_mm > 0 && cat.tinggi_mm > 0
        ? `${cat.lebar_mm}×${cat.tinggi_mm} mm`
        : 'Ukuran bebas';
    const names = Array.isArray(cat.sample_names) && cat.sample_names.length > 0
      ? ` · ${cat.sample_names.join(', ')}`
      : '';
    opts.push({
      code: cat.code,
      title: cat.code,
      subtitle: `${sizeText}${names}`,
    });
  }

  return opts;
});

const getFilteredOptions = (queryRaw: unknown): CategoryDropdownItem[] => {
  const q = String(queryRaw || '').trim().toLowerCase();
  if (!q || q === 'default') return categoryDropdownOptions.value;
  const matched = categoryDropdownOptions.value.filter(
    (o) =>
      o.code.toLowerCase().includes(q) ||
      o.subtitle.toLowerCase().includes(q),
  );
  return matched.length > 0 ? matched : categoryDropdownOptions.value;
};

const addMapping = () => {
  const used = new Set(
    store.mappings.map((m) => String(m.category || '').trim().toLowerCase()),
  );
  const nextCode =
    categoryDropdownOptions.value.find(
      (o) => !used.has(o.code.toLowerCase()),
    )?.code || 'Default';
  store.mappings.push({ category: nextCode, printer_name: '' });
  store.addLog(`[Config] Menambahkan baris pemetaan baru (${nextCode})`, 'info');
};

const removeMapping = (idx: number) => {
  if (openCategoryRowIdx.value === idx) {
    openCategoryRowIdx.value = null;
  }
  store.mappings.splice(idx, 1);
  store.addLog('[Config] Menghapus baris pemetaan ke-' + (idx + 1), 'info');
};

const selectCategoryCode = (idx: number, code: string) => {
  if (store.mappings[idx]) {
    store.mappings[idx].category = code;
  }
  openCategoryRowIdx.value = null;
};

const handleOutsideClick = (e: MouseEvent) => {
  if (containerRef.value && !containerRef.value.contains(e.target as Node)) {
    openCategoryRowIdx.value = null;
  }
};

const refreshCategories = async () => {
  await store.fetchServerCategories(true);
};

const saveLocalOnly = async () => {
  const res = await store.saveLocalMappingsOnly();
  if (res.success) {
    alert('Sukses: ' + res.message);
  } else {
    alert('Gagal: ' + res.message);
  }
};

const saveConfig = async () => {
  store.addLog('[Sync] Menyimpan konfigurasi dan mendaftarkan ke server...', 'info');
  const res = await store.syncToServer();
  if (res.success) {
    alert('Sukses: ' + res.message);
  } else {
    alert('Gagal: ' + res.message);
  }
};

onMounted(() => {
  store.fetchPrinters();
  document.addEventListener('click', handleOutsideClick);
});

onUnmounted(() => {
  document.removeEventListener('click', handleOutsideClick);
});
</script>

<template>
  <div class="p-8 z-10 pb-40" ref="containerRef">
    <div class="max-w-4xl mx-auto space-y-8 animate-enter">
      
      <!-- Active Mappings Card -->
      <Card class="overflow-visible !p-0 bg-white border border-slate-200 shadow-sm rounded-2xl">
        <div class="px-6 py-5 border-b border-slate-100 flex flex-wrap justify-between items-center gap-3 bg-slate-50/70 rounded-t-2xl">
          <div>
            <h3 class="text-base font-bold text-slate-800 flex items-center">
              <Radio class="w-4 h-4 mr-2 text-emerald-500" />
              Pemetaan Printer Aktif
            </h3>
            <p class="text-xs text-slate-500 mt-0.5">
              Pilih kode kategori &amp; ukuran dari server (atau ketik <strong>Default</strong>) lalu pasangkan ke printer Windows di PC ini
            </p>
          </div>
          <div class="flex items-center gap-2">
            <Button
              @click="refreshCategories"
              variant="outline"
              size="sm"
              class="border-slate-200 text-slate-600 hover:bg-slate-100 font-semibold"
              title="Muat ulang daftar kategori template dari server"
            >
              <RefreshCw class="w-3.5 h-3.5 mr-1.5" :class="{ 'animate-spin': store.isLoadingCategories }" />
              Refresh Kategori ({{ store.serverCategories.length }})
            </Button>
            <Button @click="addMapping" size="sm" class="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
              <Plus class="w-3.5 h-3.5 mr-1.5" />
              Tambah Printer
            </Button>
          </div>
        </div>

        <div class="p-6 space-y-3 overflow-visible">
          <!-- Loading OS printers indicator -->
          <div v-if="(store.printers || []).length === 0 && store.isServerRunning" class="py-8 flex flex-col items-center justify-center text-slate-400">
            <Loader2 class="w-6 h-6 animate-spin mb-3 text-emerald-500" />
            <p class="text-xs">Mendeteksi Printer di Windows...</p>
          </div>

          <div v-else-if="!store.isServerRunning" class="py-8 flex flex-col items-center justify-center text-slate-400">
            <p class="text-xs text-red-500 font-semibold mb-2">Local Print Service Server is offline</p>
            <p class="text-[11px]">Pastikan backend electron dijalankan dan port 18181 terbuka.</p>
          </div>

          <div v-else class="space-y-3 overflow-visible">
            <div 
              v-for="(map, idx) in store.mappings" 
              :key="idx" 
              class="flex gap-3 items-center bg-slate-50/50 border border-slate-200/60 px-4 py-3 rounded-xl shadow-sm hover:shadow-md transition-shadow relative"
              :style="{ zIndex: (store.mappings.length - idx) * 10 + 10 }"
            >
              <!-- Index badge -->
              <div class="w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-[11px] font-bold shrink-0">
                {{ idx + 1 }}
              </div>

              <!-- Dynamic Category / Size Profile Combobox -->
              <div class="w-64 shrink-0 relative" @click.stop>
                <div class="relative">
                  <input
                    v-model="map.category"
                    type="text"
                    placeholder="Default atau mis. inventaris_sn-50-40"
                    class="w-full pl-3 pr-8 py-2 text-xs font-mono font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                    @focus="openCategoryRowIdx = idx"
                  />
                  <button
                    type="button"
                    class="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                    title="Tampilkan daftar kategori dari server"
                    @click="openCategoryRowIdx = openCategoryRowIdx === idx ? null : idx"
                  >
                    <ChevronDown class="w-3.5 h-3.5 transition-transform" :class="{ 'rotate-180': openCategoryRowIdx === idx }" />
                  </button>
                </div>

                <!-- Dynamic Category Dropdown -->
                <div
                  v-if="openCategoryRowIdx === idx"
                  class="absolute left-0 right-0 mt-1 bg-white rounded-xl shadow-2xl border border-slate-200 py-1.5 max-h-64 overflow-y-auto z-[120]"
                >
                  <button
                    v-for="opt in getFilteredOptions(map.category)"
                    :key="opt.code"
                    type="button"
                    class="w-full text-left px-3 py-2 hover:bg-emerald-50 transition-colors flex flex-col gap-0.5 cursor-pointer"
                    :class="String(map.category || '').trim().toLowerCase() === opt.code.toLowerCase() ? 'bg-emerald-50/80' : ''"
                    @click="selectCategoryCode(idx, opt.code)"
                  >
                    <span class="text-xs font-mono font-bold text-slate-800">{{ opt.title }}</span>
                    <span class="text-[10.5px] text-slate-500 truncate">{{ opt.subtitle }}</span>
                  </button>
                </div>
              </div>

              <!-- Physical Hardware Select -->
              <div class="flex-1 relative z-20">
                <Select 
                  v-model="map.printer_name" 
                  :options="(store.printers || []).map(p => ({ label: p.name, value: p.name }))"
                  placeholder="Pilih hardware printer fisik..."
                >
                  <template #icon>
                    <Printer class="w-4 h-4" />
                  </template>
                </Select>
              </div>

              <!-- Delete Action button -->
              <button @click="removeMapping(idx)" class="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100 shrink-0">
                <Trash2 class="w-4 h-4" />
              </button>
            </div>

            <!-- Empty state when no mappings -->
            <div v-if="store.mappings.length === 0" class="py-8 text-center text-slate-400">
              <Printer class="w-8 h-8 mx-auto mb-2 opacity-30" />
              <p class="text-xs">Belum ada printer yang dipetakan.</p>
              <p class="text-[11px] mt-1">Klik "Tambah Printer" untuk menambahkan.</p>
            </div>
          </div>
        </div>
        
        <!-- Bottom sync action -->
        <div class="px-6 py-4 bg-slate-50/80 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 rounded-b-2xl relative z-0">
          <p class="text-[11px] text-slate-500">
            Untuk pemakaian di PC ini saja (tanpa perlu daftar ke server), pilih <strong>Simpan Lokal Saja</strong>. Bisa memisahkan beberapa kode dengan koma.
          </p>
          <div class="flex items-center gap-2">
            <Button @click="saveLocalOnly" variant="outline" class="border-slate-300 text-slate-700 hover:bg-slate-100 font-semibold">
              <Save class="w-4 h-4 mr-2" />
              Simpan Lokal Saja
            </Button>
            <Button @click="saveConfig" class="bg-slate-800 hover:bg-slate-950 text-white font-semibold">
              <Save class="w-4 h-4 mr-2" />
              Save &amp; Sync Server
            </Button>
          </div>
        </div>
      </Card>
      
    </div>
  </div>
</template>
