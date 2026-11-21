// Start a shell drag on a dedicated STA so Explorer handles transfers,
// conflict dialogs and cancellation, including transfers between volumes.
package main

import (
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

type shellObject struct {
	methods *struct{ queryInterface, addRef, release, bindToHandler uintptr }
}

func (obj *shellObject) release() {
	syscall.SyscallN(obj.methods.release, uintptr(unsafe.Pointer(obj)))
}

func moveFile(path string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ole := syscall.NewLazyDLL("ole32.dll")
	shell := syscall.NewLazyDLL("shell32.dll")
	hr, _, _ := ole.NewProc("OleInitialize").Call(0)
	if int32(hr) < 0 {
		return fmt.Errorf("OleInitialize: %#x", hr)
	}
	defer ole.NewProc("OleUninitialize").Call()

	wide, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	itemIID := syscall.GUID{Data1: 0x43826d1e, Data2: 0xe718, Data3: 0x42ee, Data4: [8]byte{0xbc, 0x55, 0xa1, 0xe2, 0x61, 0xc3, 0x7b, 0xfe}}
	var item *shellObject
	hr, _, _ = shell.NewProc("SHCreateItemFromParsingName").Call(uintptr(unsafe.Pointer(wide)), 0, uintptr(unsafe.Pointer(&itemIID)), uintptr(unsafe.Pointer(&item)))
	if int32(hr) < 0 {
		return fmt.Errorf("SHCreateItemFromParsingName: %#x", hr)
	}
	defer item.release()

	dataHandler := syscall.GUID{Data1: 0xb8c0bd9f, Data2: 0xed24, Data3: 0x455c, Data4: [8]byte{0x83, 0xe6, 0xd5, 0x39, 0x0c, 0x4f, 0xe8, 0xc4}}
	dataIID := syscall.GUID{Data1: 0x10e, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	var data *shellObject
	hr, _, _ = syscall.SyscallN(item.methods.bindToHandler, uintptr(unsafe.Pointer(item)), 0, uintptr(unsafe.Pointer(&dataHandler)), uintptr(unsafe.Pointer(&dataIID)), uintptr(unsafe.Pointer(&data)))
	if int32(hr) < 0 {
		return fmt.Errorf("BindToHandler: %#x", hr)
	}
	defer data.release()

	down, _, _ := user.NewProc("GetAsyncKeyState").Call(1)
	if down&0x8000 == 0 {
		return nil
	}
	const move = 2
	const dropped = 0x40100
	var effect uint32
	hr, _, _ = shell.NewProc("SHDoDragDrop").Call(0, uintptr(unsafe.Pointer(data)), 0, move, uintptr(unsafe.Pointer(&effect)))
	if int32(hr) < 0 {
		return fmt.Errorf("SHDoDragDrop: %#x", hr)
	}
	if hr == dropped {
		// Explorer may return NONE after an optimized move it performed itself.
		if _, err := os.Lstat(path); os.IsNotExist(err) {
			fmt.Println("moved")
		}
	}
	return nil
}
