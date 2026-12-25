<template>
  <br />
  <div>
    <nav>
      <p>
        <router-link to="/ag">AG Grid</router-link> |
        <router-link to="/ht">Handsontable</router-link> |
        <router-link to="/rv">RevoGrid</router-link>
      </p>
    </nav>
    <hr />
    <p>{{ rowsNumber }} rows × {{ colsNumber }} columns · deterministic numeric data.</p>
    <p>Run the repeated production benchmark to measure first-cell latency and scrolling.</p>
    <router-view :colsNumber="colsNumber" :rowsNumber="rowsNumber" />
  </div>
</template>

<script setup lang="ts">
const colsNumber = window.colsNumber ?? 100;
const rowsNumber = window.rowsNumber ?? 1000;
</script>
