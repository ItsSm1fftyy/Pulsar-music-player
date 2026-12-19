// Pulsar.exe — запуск плеера двойным щелчком, без окна консоли.
// Лежит в папке плеера рядом с run.py. Находит установленный Python и запускает run.py.
// Если что-то не так (нет Python, плеер не стартовал), показывает понятное окно с сообщением.
package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const createNoWindow = 0x08000000

var (
	user32      = syscall.NewLazyDLL("user32.dll")
	messageBox  = user32.NewProc("MessageBoxW")
	shell32     = syscall.NewLazyDLL("shell32.dll")
	shellExecute = shell32.NewProc("ShellExecuteW")
)

func msg(text string, flags uintptr) int {
	t, _ := syscall.UTF16PtrFromString(text)
	c, _ := syscall.UTF16PtrFromString("Velvet Needle")
	r, _, _ := messageBox.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), flags)
	return int(r)
}

func openURL(u string) {
	op, _ := syscall.UTF16PtrFromString("open")
	p, _ := syscall.UTF16PtrFromString(u)
	shellExecute.Call(0, uintptr(unsafe.Pointer(op)), uintptr(unsafe.Pointer(p)), 0, 0, 1)
}

type candidate struct {
	exe  string
	args []string
}

func exists(p string) bool { st, err := os.Stat(p); return err == nil && !st.IsDir() }

// Где искать Python: обычные установки с python.org, лаунчер py, затем то, что есть в PATH.
// Заглушки Microsoft Store (WindowsApps) — в последнюю очередь: без установленного Python они открывают магазин.
func pythons() []candidate {
	var out, store []candidate
	add := func(c candidate) {
		if strings.Contains(strings.ToLower(c.exe), `\windowsapps\`) {
			store = append(store, c)
		} else {
			out = append(out, c)
		}
	}
	var dirs []string
	for _, base := range []string{
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "Python"),
		os.Getenv("ProgramFiles"), os.Getenv("ProgramW6432"), os.Getenv("ProgramFiles(x86)"),
		os.Getenv("SystemDrive") + `\`,
	} {
		if base == "" {
			continue
		}
		m, _ := filepath.Glob(filepath.Join(base, "Python3*"))
		dirs = append(dirs, m...)
	}
	// новые версии первыми: 3.13 раньше 3.9 (по строке «Python39» > «Python313», поэтому сравниваем числа)
	sort.SliceStable(dirs, func(i, j int) bool { return pyVer(dirs[i]) > pyVer(dirs[j]) })
	for _, d := range dirs {
		if p := filepath.Join(d, "pythonw.exe"); exists(p) {
			add(candidate{p, nil})
		}
	}
	for _, name := range []string{"pyw.exe", "pythonw.exe", "py.exe", "python.exe"} {
		if p, err := exec.LookPath(name); err == nil {
			var a []string
			if strings.HasPrefix(strings.ToLower(filepath.Base(p)), "py") && len(filepath.Base(p)) <= 7 {
				a = []string{"-3"} // pyw.exe / py.exe: самый новый Python 3
			}
			add(candidate{p, a})
		}
	}
	return append(out, store...)
}

// "Python312" -> 312, "Python39" -> 39 (чтобы 3.12 шёл раньше 3.9)
func pyVer(dir string) int {
	s := strings.TrimPrefix(strings.ToLower(filepath.Base(dir)), "python")
	s = strings.TrimSuffix(s, "-32")
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			break
		}
		n = n*10 + int(r-'0')
	}
	if n >= 30 && n < 100 { // 3.x, где x из одной цифры: 39 -> 309
		n = 300 + n%10
	}
	return n
}

func findPlayer() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	dir := filepath.Dir(exe)
	for _, d := range []string{dir, filepath.Join(dir, "pulsar"), filepath.Join(dir, "Pulsar")} {
		if exists(filepath.Join(d, "run.py")) && exists(filepath.Join(d, "pulsar", "app.py")) {
			return d
		}
	}
	return ""
}

func tail(s string, lines int) string {
	parts := strings.Split(strings.TrimSpace(strings.ReplaceAll(s, "\r\n", "\n")), "\n")
	if len(parts) > lines {
		parts = parts[len(parts)-lines:]
	}
	return strings.Join(parts, "\n")
}

func main() {
	dir := findPlayer()
	if dir == "" {
		msg("Не найден плеер рядом с Pulsar.exe.\n\nPulsar.exe должен лежать в папке плеера, рядом с файлом run.py и папкой pulsar.", 0x10)
		return
	}
	cands := pythons()
	if len(cands) == 0 {
		if msg("Для работы Velvet Needle нужен Python 3.8 или новее, а он не найден.\n\nОткрыть страницу загрузки Python? При установке отметьте галочку «Add python.exe to PATH».", 0x14) == 6 {
			openURL("https://www.python.org/downloads/")
		}
		return
	}
	logPath := filepath.Join(os.TempDir(), "pulsar-launch.log")
	var lastErr string
	for _, c := range cands {
		logf, err := os.Create(logPath)
		if err != nil {
			logf = nil
		}
		args := append(append([]string{}, c.args...), "run.py")
		args = append(args, os.Args[1:]...)
		cmd := exec.Command(c.exe, args...)
		cmd.Dir = dir
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
		if logf != nil {
			cmd.Stdout, cmd.Stderr = logf, logf // в файл, а не в канал: плеер продолжит писать в него и после выхода лаунчера
		}
		if err := cmd.Start(); err != nil {
			lastErr = err.Error()
			if logf != nil {
				logf.Close()
			}
			continue
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case err := <-done: // плеер завершился сам: либо уже был запущен (открыл окно), либо ошибка
			if logf != nil {
				logf.Close()
			}
			if err == nil {
				return
			}
			b, _ := os.ReadFile(logPath)
			lastErr = tail(string(b), 12)
			if strings.Contains(lastErr, "SyntaxError") || strings.Contains(lastErr, "No module named") || lastErr == "" {
				continue // старый или неполный Python — пробуем следующий
			}
			msg("Velvet Needle не запустился.\n\n"+lastErr+"\n\nПодробности: "+logPath, 0x10)
			return
		case <-time.After(8 * time.Second): // работает: окно плеера уже открывается, лаунчер больше не нужен
			return
		}
	}
	msg("Не получилось запустить Velvet Needle ни одной из найденных версий Python.\n\nНужен Python 3.8 или новее.\n\n"+lastErr, 0x10)
}
