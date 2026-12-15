// 文件保存：优先使用 File System Access API（Chrome/Edge 的“另存为”对话框），
// 不支持或被拒绝时回退到浏览器下载。

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function supportsFilePicker() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

function abortError(error) {
  return error && (error.name === 'AbortError' || error.code === 20);
}

/**
 * 打开“另存为”对话框。
 * @returns {Promise<{handle: FileSystemFileHandle|null, canceled: boolean}>}
 */
export async function pickSaveTarget(suggestedName, accept) {
  if (!supportsFilePicker()) return { handle: null, canceled: false };
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: [{ description: 'Excel 工作簿', accept }],
    });
    return { handle, canceled: false };
  } catch (error) {
    if (abortError(error)) return { handle: null, canceled: true };
    // 例如被 iframe / 权限策略拒绝，退回下载
    console.warn('showSaveFilePicker 不可用，改用下载', error);
    return { handle: null, canceled: false };
  }
}

export async function writeBlob(handle, blob) {
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }
  return handle.name || '';
}

// Android 壳层注入的原生桥（见 android/java/app/canvassheet/MainActivity.java）
export function androidHost() {
  return (typeof window !== 'undefined' && window.AndroidHost) || null;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件内容失败'));
    reader.readAsDataURL(blob);
  });
}

/**
 * 保存 Blob。
 * @returns {Promise<'saved'|'canceled'|'failed'|'downloaded'>}
 */
export async function downloadBlob(blob, fileName) {
  // WebView 不实现 showSaveFilePicker，a[download] 也不会触发下载：
  // 交给壳层弹系统的“保存到”对话框，写完再由壳层回调结果
  const host = androidHost();
  if (host && typeof host.saveFile === 'function') {
    try {
      const base64 = await blobToBase64(blob);
      const result = await new Promise((resolve) => {
        window.__canvasSheetSaveResult = resolve;
        host.saveFile(fileName, blob.type || 'application/octet-stream', base64);
      });
      if (result === 'saved' || result === 'canceled') return result;
      return 'failed';
    } catch (error) {
      console.error('导出内容读取失败', error);
      return 'failed';
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}

/**
 * 保存 Blob：有 File System Access API 时让用户选择路径，否则下载。
 * @returns {Promise<{status: 'saved'|'downloaded'|'canceled', fileName: string}>}
 */
export async function saveBlob(blob, fileName, accept) {
  const target = await pickSaveTarget(fileName, accept);
  if (target.canceled) return { status: 'canceled', fileName };
  if (target.handle) {
    const savedName = await writeBlob(target.handle, blob);
    return { status: 'saved', fileName: savedName || fileName };
  }
  return { status: await downloadBlob(blob, fileName), fileName };
}
