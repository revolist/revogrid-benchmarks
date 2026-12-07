/* global __COMPARE_GRIDS_BUILD__, __COMPARE_GRIDS_SCRIPT_URL__ */
import * as Core from '@revolist/revogrid';
import {
  ColumnCollapsePlugin,
  ExportExcelPlugin,
  RowSelectPlugin,
  commonAggregators,
} from '@revolist/revogrid-pro';
import {
  PIVOT_MODEL_CHANGED_EVENT,
  PivotPlugin,
  getPivotColumnMeta,
  getPivotRowMeta,
} from '@revolist/pivot';
import '@revolist/revogrid-pro/styles.css';
import '@revolist/pivot/styles.css';

for (const [name, register] of Object.entries(Core)) {
  if (
    name.startsWith('defineCustomElement') &&
    typeof register === 'function'
  ) {
    register();
  }
}

const stylesheet = document.createElement('link');
stylesheet.rel = 'stylesheet';
stylesheet.href = new URL('revogrid.css', __COMPARE_GRIDS_SCRIPT_URL__).href;
document.head.appendChild(stylesheet);

window.RevoGrid = Core;
window.RevoGridPro = {
  ColumnCollapsePlugin,
  ExportExcelPlugin,
  RowSelectPlugin,
  commonAggregators,
  buildInfo: __COMPARE_GRIDS_BUILD__,
};
window.RevoGridPivot = {
  PIVOT_MODEL_CHANGED_EVENT,
  PivotPlugin,
  getPivotColumnMeta,
  getPivotRowMeta,
};
