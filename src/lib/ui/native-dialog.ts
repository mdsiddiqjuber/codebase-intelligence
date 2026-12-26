export interface NativeDialogController {
  open: boolean;
  showModal(): void;
  close(): void;
}

export function openNativeDialog(dialog: NativeDialogController | null): boolean {
  if (!dialog || dialog.open) return false;
  dialog.showModal();
  return true;
}

export function closeNativeDialog(
  dialog: NativeDialogController | null,
  canClose: boolean
): boolean {
  if (!dialog || !dialog.open || !canClose) return false;
  dialog.close();
  return true;
}
