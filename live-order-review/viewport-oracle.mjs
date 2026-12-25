export function installViewportOracle() {
  const renderState = cell => {
    if (!cell?.checkVisibility({opacityProperty:true, visibilityProperty:true, contentVisibilityAuto:true})) return 'hidden';
    let {left,right,top,bottom} = cell.getBoundingClientRect();
    left = Math.max(left,0); right = Math.min(right,innerWidth);
    top = Math.max(top,0); bottom = Math.min(bottom,innerHeight);
    for (let ancestor=cell.parentElement; ancestor; ancestor=ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      const rect = ancestor.getBoundingClientRect();
      const x = rect.left + ancestor.clientLeft;
      const y = rect.top + ancestor.clientTop;
      if (style.overflowX !== 'visible') {
        left = Math.max(left,x); right = Math.min(right,x+ancestor.clientWidth);
      }
      if (style.overflowY !== 'visible') {
        top = Math.max(top,y); bottom = Math.min(bottom,y+ancestor.clientHeight);
      }
    }
    return right > left && bottom > top ? 'visible' : 'clipped';
  };
  window.benchPairState = (row,id,column,text) => {
    const pinned = document.querySelector(`revogr-viewport-scroll.colPinStart revogr-data[type="rgRow"] [data-rgrow="${row}"][data-rgcol="0"]`);
    const main = document.querySelector(`revogr-viewport-scroll.rgCol revogr-data[type="rgRow"] [data-rgrow="${row}"][data-rgcol="${column}"]`);
    if (pinned?.textContent?.trim() !== String(id) || main?.textContent?.trim() !== text) return 'mismatch';
    const states = [renderState(pinned),renderState(main)];
    return states.every(state=>state===states[0]) ? states[0] : 'mixed';
  };
  window.benchPair = (...args) => window.benchPairState(...args) === 'visible';
  window.benchVisibleCount = viewport => [...document.querySelectorAll(`revogr-viewport-scroll.${viewport} revogr-data[type="rgRow"] .rgCell`)].filter(cell=>renderState(cell)==='visible').length;
  window.benchScroll = () => {
    const main = document.querySelector('revogr-viewport-scroll.rgCol');
    const pinned = document.querySelector('revogr-viewport-scroll.colPinStart');
    return [main.scrollLeft, main.querySelector('.scroll-rgRow').scrollTop, pinned.querySelector('.scroll-rgRow').scrollTop];
  };

}
