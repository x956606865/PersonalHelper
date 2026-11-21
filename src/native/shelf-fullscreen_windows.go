// A single background watcher. Send physical monitor centers only when the
// fullscreen set changes, so Electron can map them to its DPI-aware displays.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
	"syscall"
	"time"
	"unsafe"
)

var user = syscall.NewLazyDLL("user32.dll")
var dwm = syscall.NewLazyDLL("dwmapi.dll").NewProc("DwmGetWindowAttribute")
var enum = user.NewProc("EnumWindows")
var visible = user.NewProc("IsWindowVisible")
var iconic = user.NewProc("IsIconic")
var style = user.NewProc("GetWindowLongW")
var className = user.NewProc("GetClassNameW")
var monitor = user.NewProc("MonitorFromWindow")
var monitorInfo = user.NewProc("GetMonitorInfoW")
var windowRect = user.NewProc("GetWindowRect")
var foreground = user.NewProc("GetForegroundWindow")
var query = syscall.NewLazyDLL("shell32.dll").NewProc("SHQueryUserNotificationState")

type rect struct{ L, T, R, B int32 }
type info struct {
	Size         uint32
	Bounds, Work rect
	Flags        uint32
}
type point struct {
	X int32 `json:"x"`
	Y int32 `json:"y"`
}

var seen map[uintptr]bool
var full []point
var shellDrag bool

func visit(hwnd, unused uintptr) uintptr {
	v, _, _ := visible.Call(hwnd)
	i, _, _ := iconic.Call(hwnd)
	if v == 0 || i != 0 {
		return 1
	}
	var name [128]uint16
	className.Call(hwnd, uintptr(unsafe.Pointer(&name[0])), 128)
	switch syscall.UTF16ToString(name[:]) {
	case "SysDragImage":
		shellDrag = true
		return 1
	case "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd":
		return 1
	}
	m, _, _ := monitor.Call(hwnd, 0)
	if m == 0 || seen[m] {
		return 1
	}
	var cloaked uint32
	dwm.Call(hwnd, 14, uintptr(unsafe.Pointer(&cloaked)), 4)
	if cloaked != 0 {
		return 1
	}
	ex, _, _ := style.Call(hwnd, ^uintptr(19)) // GWL_EXSTYLE = -20
	if ex&0x80 != 0 {
		return 1
	} // WS_EX_TOOLWINDOW
	var mi info
	mi.Size = uint32(unsafe.Sizeof(mi))
	if ok, _, _ := monitorInfo.Call(m, uintptr(unsafe.Pointer(&mi))); ok == 0 {
		return 1
	}
	var r rect
	hr, _, _ := dwm.Call(hwnd, 9, uintptr(unsafe.Pointer(&r)), unsafe.Sizeof(r))
	if hr != 0 {
		windowRect.Call(hwnd, uintptr(unsafe.Pointer(&r)))
	}
	b := mi.Bounds
	c := point{(b.L + b.R) / 2, (b.T + b.B) / 2}
	if c.X < r.L || c.X >= r.R || c.Y < r.T || c.Y >= r.B {
		return 1
	}
	seen[m] = true
	if r.L <= b.L && r.T <= b.T && r.R >= b.R && r.B >= b.B {
		full = append(full, c)
	}
	return 1
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == "--move" {
		if err := moveFile(os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	user.NewProc("SetProcessDpiAwarenessContext").Call(^uintptr(3)) // PER_MONITOR_AWARE_V2
	go func() { io.Copy(io.Discard, os.Stdin); os.Exit(0) }()
	callback := syscall.NewCallback(visit)
	last := ""
	for {
		seen = map[uintptr]bool{}
		full = []point{}
		shellDrag = false
		enum.Call(callback, 0)
		var state uint32
		query.Call(uintptr(unsafe.Pointer(&state)))
		if state == 3 { // Exclusive Direct3D may not have a desktop-sized window.
			w, _, _ := foreground.Call()
			m, _, _ := monitor.Call(w, 2)
			var mi info
			mi.Size = uint32(unsafe.Sizeof(mi))
			if ok, _, _ := monitorInfo.Call(m, uintptr(unsafe.Pointer(&mi))); ok != 0 {
				b := mi.Bounds
				full = append(full, point{(b.L + b.R) / 2, (b.T + b.B) / 2})
			}
		}
		sort.Slice(full, func(i, j int) bool {
			if full[i].X == full[j].X {
				return full[i].Y < full[j].Y
			}
			return full[i].X < full[j].X
		})
		bytes, _ := json.Marshal(struct {
			Displays []point `json:"displays"`
			Dragging bool    `json:"dragging"`
		}{full, shellDrag})
		line := string(bytes)
		if line != last {
			fmt.Println(line)
			last = line
		}
		time.Sleep(350 * time.Millisecond)
	}
}
