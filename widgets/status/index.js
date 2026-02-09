const os = require('os');
const { ipcRenderer } = require('electron');
const { exec } = require('child_process');

// DOM Elements
const labelEl = document.getElementById('label');
const valueEl = document.getElementById('value');
const iconContainer = document.getElementById('icon-container');
const canvas = document.getElementById('bg-chart');
const ctx = canvas.getContext('2d');

// State
let config = {
    monitorType: 'cpu', // cpu, memory, disk_c, disk_d
    showGraph: true
};

let history = []; // Value history for graph (0-100)
const maxHistory = 60;
let lastCpuInfo = null;
let updateInterval = null;

// Icons
const ICONS = {
    cpu: '<svg viewBox="0 0 24 24"><path d="M14 20H10V22H14V20ZM17 20H21C21.5523 20 22 19.5523 22 19V17H20V19H17V20ZM7 20H3V19H5.00019L5 17H3V15H5V13H3V11H5V9H3V7H5V4C5 3.44772 5.44772 3 6 3H18C18.5523 3 19 3.44772 19 4V7H21V9H19V11H21V13H19V15H21V17H19V19C19 19.5523 18.5523 20 18 20H17V22H14V20H10V22H7V20ZM7 17H17V7H7V17ZM9 9H15V15H9V9Z"/></svg>',
    memory: '<svg viewBox="0 0 24 24"><path d="M4 7v2h16V7H4zm0 4v2h16v-2H4zm0 4v2h16v-2H4zM4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/></svg>', // Simple stack
    disk: '<svg viewBox="0 0 24 24"><path d="M19 2H5C4.44772 2 4 2.44772 4 3V21C4 21.5523 4.44772 22 5 22H19C19.5523 22 20 21.5523 20 21V3C20 2.44772 19.5523 2 19 2ZM18 20H6V4H18V20ZM15 16H16V18H15V16ZM15 12H16V14H15V12Z"/></svg>'
};

// Init
function init() {
    // Resize canvas
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    // Listen for config
    ipcRenderer.on('config-updated', (event, newConfig) => {
        applyConfig(newConfig);
    });

    // Initial config apply (defaults)
    applyConfig(config);

    // Start loop
    startMonitoring();
}

function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;
    drawGraph();
}

function applyConfig(newConfig) {
    if (!newConfig) return;
    
    // Merge
    config = { ...config, ...newConfig };

    // Update Icon & Label
    updateMeta();

    // Reset history if type changed? No need, just let it slide.
    
    // Toggle Graph
    canvas.style.display = config.showGraph ? 'block' : 'none';
    
    // Refresh immediately
    updateData();
}

function updateMeta() {
    let iconSvg = ICONS.cpu;
    let labelText = 'CPU';

    if (config.monitorType === 'memory') {
        iconSvg = ICONS.memory;
        labelText = 'MEMORY';
    } else if (config.monitorType.startsWith('disk')) {
        iconSvg = ICONS.disk;
        const drive = config.monitorType.split('_')[1].toUpperCase();
        labelText = `DISK (${drive}:)`;
    }

    iconContainer.innerHTML = iconSvg;
    labelEl.innerText = labelText;
}

function startMonitoring() {
    if (updateInterval) clearInterval(updateInterval);
    updateInterval = setInterval(updateData, 1500); // 1.5s interval
    updateData();
}

async function updateData() {
    let value = 0; // 0-100 percentage usually
    let displayValue = '';

    if (config.monitorType === 'cpu') {
        value = await getCpuUsage();
        displayValue = `${Math.round(value)}%`;
    } else if (config.monitorType === 'memory') {
        const total = os.totalmem();
        const free = os.freemem();
        const used = total - free;
        value = (used / total) * 100;
        displayValue = `${Math.round(value)}%`;
    } else if (config.monitorType.startsWith('disk')) {
        const drive = config.monitorType.split('_')[1]; // c or d
        try {
            const info = await getDiskInfo(`${drive}:`);
            if (info) {
                // Info has free and size
                const total = info.Size;
                const free = info.FreeSpace;
                const used = total - free;
                value = (used / total) * 100;
                
                // Format free space
                const freeGB = (free / 1024 / 1024 / 1024).toFixed(1);
                displayValue = `${freeGB} GB`; 
            } else {
                value = 0;
                displayValue = 'N/A';
            }
        } catch (e) {
            value = 0;
            displayValue = 'Err';
        }
    }

    valueEl.innerText = displayValue;
    
    // Update history
    history.push(value);
    if (history.length > maxHistory) history.shift();
    
    if (config.showGraph) drawGraph();
}

// Helpers
function getCpuUsage() {
    return new Promise((resolve) => {
        const cpus = os.cpus();
        let idle = 0;
        let total = 0;

        cpus.forEach(cpu => {
            for (let type in cpu.times) {
                total += cpu.times[type];
            }
            idle += cpu.times.idle;
        });

        if (lastCpuInfo) {
            const idleDiff = idle - lastCpuInfo.idle;
            const totalDiff = total - lastCpuInfo.total;
            const percentage = 100 - Math.round(100 * idleDiff / totalDiff);
            lastCpuInfo = { idle, total };
            resolve(percentage);
        } else {
            lastCpuInfo = { idle, total };
            setTimeout(() => {
                resolve(getCpuUsage()); // Recursive for first time
            }, 100);
        }
    });
}

function getDiskInfo(driveLetter) {
    return new Promise((resolve) => {
        if (os.platform() !== 'win32') {
            resolve(null); // Only support windows for wmic
            return;
        }

        exec(`wmic logicaldisk where "DeviceID='${driveLetter.toUpperCase()}'" get FreeSpace,Size /value`, (error, stdout) => {
            if (error) {
                resolve(null);
                return;
            }
            
            // Parse
            // FreeSpace=...
            // Size=...
            const lines = stdout.trim().split('\r\r\n'); // WMIC weird output
            let free = 0;
            let size = 0;
            
            lines.forEach(line => {
                const parts = line.split('=');
                if (parts.length === 2) {
                    const key = parts[0].trim();
                    const val = parseFloat(parts[1].trim());
                    if (key === 'FreeSpace') free = val;
                    if (key === 'Size') size = val;
                }
            });
            
            if (size > 0) resolve({ FreeSpace: free, Size: size });
            else resolve(null);
        });
    });
}

function drawGraph() {
    if (!ctx) return;
    
    const w = canvas.width;
    const h = canvas.height;
    
    ctx.clearRect(0, 0, w, h);
    
    if (history.length < 2) return;
    
    ctx.beginPath();
    ctx.moveTo(w, h); // Bottom right
    ctx.lineTo(0, h); // Bottom left
    
    // Draw line
    const step = w / (maxHistory - 1);
    
    // Start from left (history[0] is oldest)
    // Actually we want history[last] at right.
    // So let's map history index to x.
    
    // We want to fill the available history into the width.
    // If we have fewer points than maxHistory, just stretch? Or keep scale?
    // Let's keep scale fixed (step).
    
    const startX = w - ((history.length - 1) * step);
    
    for (let i = 0; i < history.length; i++) {
        const val = history[i];
        const x = startX + i * step;
        const y = h - (val / 100) * h; // 0 at bottom
        
        if (i === 0) ctx.lineTo(x, y);
        else ctx.lineTo(x, y);
    }
    
    ctx.lineTo(w, h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.fill();
    
    // Stroke
    ctx.beginPath();
    for (let i = 0; i < history.length; i++) {
        const val = history[i];
        const x = startX + i * step;
        const y = h - (val / 100) * h;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = 2;
    ctx.stroke();
}

// Start
init();
