const msg = document.getElementById('msg');
const btn = document.getElementById('go');
btn.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    msg.textContent = 'Microphone allowed. You can close this tab.';
    btn.querySelector('span').textContent = 'Close tab';
    btn.onclick = () => window.close();
  } catch (err) {
    msg.textContent = `Microphone blocked (${err.name}). Open chrome://settings/content/microphone and allow this extension.`;
  }
});
