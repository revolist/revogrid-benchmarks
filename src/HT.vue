<template>
  <div class="page" v-if="settings?.data.length > 0">
    <HotTable
      :settings="settings"
      licenseKey="non-commercial-and-evaluation"
      style="width: 100%; height: 600px"
    ></HotTable>
  </div>
</template>

<script setup lang="ts">
import { HotTable } from "@handsontable/vue3";
import { registerAllModules } from "handsontable/registry";
import "handsontable/dist/handsontable.full.css";
import { fetchData, generateHeader } from "./api";
import { onMounted, ref } from "vue";
registerAllModules();
const settings = ref<any | null>(null);

const { colsNumber, rowsNumber } = defineProps<{
  colsNumber: number;
  rowsNumber: number;
}>();
onMounted(async () => {
  const rowData = await fetchData(rowsNumber, colsNumber, true); // Transform data into Handsontable's array format

  settings.value = {
    data: rowData,
    colWidths: 100,
    rowHeights: 23,
    colHeaders: Array.from({ length: colsNumber }, (_, i) => generateHeader(i)),
    columnHeaderHeight: 23,
    height: "600px",
  };
});
</script>
