export function deleteDialogText(dirty: boolean, mac = typeof navigator !== 'undefined' && navigator.platform?.includes('Mac')) {
  const bin = mac ? '废纸篓' : '系统回收站'
  return (dirty ? '这篇文档有未保存的改动。选择放弃改动后，只能恢复上次保存的版本。' : '') +
    `文件将移入${bin}，可从那里恢复。`
}
