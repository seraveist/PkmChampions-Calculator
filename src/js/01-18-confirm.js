import { renderTrustedHTML } from './01-core.js';

function confirmUiReplacement({ title, message, actionLabel }) {
  return new Promise((resolve, reject) => {
    const previousFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.id = 'partyPresetConfirm';
    dialog.className = 'ui-dialog ui-surface party-preset-confirm';
    dialog.setAttribute('aria-labelledby', 'partyPresetConfirmTitle');
    dialog.setAttribute('aria-describedby', 'partyPresetConfirmMessage');
    renderTrustedHTML(dialog, `<div class="dialog-heading"><h2 id="partyPresetConfirmTitle"></h2></div>
      <p id="partyPresetConfirmMessage" class="party-preset-confirm-message"></p>
      <div class="dialog-actions"><button type="button" class="ui-button" data-party-confirm-cancel>취소</button>
      <button type="button" class="ui-button ui-button--primary" data-party-confirm-apply></button></div>`);
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('p').textContent = message;
    const cancel = dialog.querySelector('[data-party-confirm-cancel]');
    cancel.textContent = '취소';
    const apply = dialog.querySelector('[data-party-confirm-apply]');
    apply.textContent = actionLabel;
    cancel.addEventListener('click', () => dialog.close('cancel'));
    apply.addEventListener('click', () => dialog.close('apply'));
    dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close('cancel'); });
    dialog.addEventListener('close', () => {
      const accepted = dialog.returnValue === 'apply';
      dialog.remove();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      resolve(accepted);
    }, { once: true });
    document.body.appendChild(dialog);
    try { dialog.showModal(); cancel.focus({ preventScroll: true }); }
    catch (error) { dialog.remove(); reject(error); }
  });
}

export { confirmUiReplacement };
