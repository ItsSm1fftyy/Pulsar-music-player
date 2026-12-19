// Velvet Needle.exe: запуск плеера двойным щелчком, без окна консоли.
// Лежит в папке плеера рядом с run.py. Находит установленный Python и запускает run.py.
// Если что-то не так (нет Python, плеер не стартовал), показывает понятное окно с сообщением.
// Сборка: build.bat (компилятор C# уже есть в Windows, ставить ничего не нужно).
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

[assembly: AssemblyTitle("Velvet Needle")]
[assembly: AssemblyProduct("Velvet Needle")]
[assembly: AssemblyDescription("Velvet Needle")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Launcher
{
    const string Name = "Velvet Needle";

    [STAThread]
    static int Main(string[] argv)
    {
        string dir = FindPlayer();
        if (dir == null)
        {
            Box("Рядом с этой программой нет самого плеера.\n\n«Velvet Needle.exe» должен лежать в папке плеера, рядом с файлом run.py и папкой pulsar. " +
                "Если вы открыли его прямо из архива, сначала распакуйте архив целиком.", Error);
            return 1;
        }
        List<string[]> found = Pythons();
        string last = "";
        // вывод плеера пишется в файл: если он не запустится, текст ошибки попадёт в окно
        string log = Path.Combine(Path.GetTempPath(), "velvet-needle-launch.log");
        Environment.SetEnvironmentVariable("PYTHONIOENCODING", "utf-8:replace");
        foreach (string[] py in found)
        {
            var line = new StringBuilder(Quote(py[0]));
            if (py[1] != null) line.Append(' ').Append(py[1]);
            line.Append(" run.py");
            foreach (string a in argv) line.Append(' ').Append(Quote(a));
            int code;
            try { code = Run(py[0], line, dir, log); }
            catch (Win32Exception e) { last = e.Message; continue; }
            if (code == Running || code == 0) return 0;   // работает или уже был запущен и открыл окно
            last = Tail(log, 12);
            // старый, неполный или ненастоящий Python (заглушка Microsoft Store): пробуем следующий
            if (last == "" || last.Contains("SyntaxError") || last.Contains("No module named") || last.Contains("Microsoft Store")) continue;
            Box(Name + " не запустился.\n\n" + last + "\n\nПодробности: " + log, Error);
            return 1;
        }
        string why = found.Count == 0 || last == "" ? "" : "\n\n" + last;
        if (Box("Для работы " + Name + " нужен Python 3.8 или новее, а он не найден." + why +
                "\n\nОткрыть страницу загрузки Python? При установке отметьте галочку «Add python.exe to PATH».", YesNo) == Yes)
            Process.Start(new ProcessStartInfo("https://www.python.org/downloads/") { UseShellExecute = true });
        return 1;
    }

    static string FindPlayer()
    {
        string here = AppDomain.CurrentDomain.BaseDirectory;
        foreach (string d in new[] { here, Path.Combine(here, "pulsar"), Path.Combine(here, "Velvet Needle") })
            if (File.Exists(Path.Combine(d, "run.py")) && File.Exists(Path.Combine(d, "pulsar", "app.py"))) return d;
        return null;
    }

    // Где искать Python: обычные установки с python.org, затем то, что есть в PATH. Пары «программа, параметр».
    // Заглушки Microsoft Store (WindowsApps) идут последними: без установленного Python они открывают магазин.
    static List<string[]> Pythons()
    {
        var all = new List<string[]>();
        var dirs = new List<string>();
        string drive = Environment.GetEnvironmentVariable("SystemDrive");
        foreach (string root in new[] {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Python"),
            Environment.GetEnvironmentVariable("ProgramW6432"), Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetEnvironmentVariable("ProgramFiles(x86)"), drive == null ? null : drive + "\\" })
        {
            if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) continue;
            try { dirs.AddRange(Directory.GetDirectories(root, "Python3*")); } catch (Exception) { /* нет доступа */ }
        }
        dirs.Sort((a, b) => Version(b).CompareTo(Version(a)));   // новые версии первыми
        foreach (string d in dirs) Add(all, Path.Combine(d, "pythonw.exe"), null);
        foreach (string name in new[] { "pyw.exe", "pythonw.exe", "py.exe", "python.exe" })
            foreach (string d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                string p;
                try { p = Path.Combine(Environment.ExpandEnvironmentVariables(d.Trim().Trim('"')), name); } catch (ArgumentException) { continue; }
                if (Path.IsPathRooted(p)) Add(all, p, name.Length <= 7 ? "-3" : null);   // py.exe и pyw.exe сами берут самый новый Python 3
            }
        var store = all.FindAll(x => x[0].IndexOf("\\windowsapps\\", StringComparison.OrdinalIgnoreCase) >= 0);
        all.RemoveAll(x => store.Contains(x));
        all.AddRange(store);
        return all;
    }

    static void Add(List<string[]> to, string path, string arg)
    {
        if (File.Exists(path) && !to.Exists(x => string.Equals(x[0], path, StringComparison.OrdinalIgnoreCase))) to.Add(new[] { path, arg });
    }

    // «Python312» → 312, «Python39» → 309, чтобы 3.12 шёл раньше 3.9
    static int Version(string dir)
    {
        int n = 0;
        foreach (char c in Path.GetFileName(dir).Substring("Python".Length)) { if (c < '0' || c > '9') break; n = n * 10 + (c - '0'); }
        return n >= 30 && n < 100 ? 300 + n % 10 : n;
    }

    static string Tail(string file, int lines)
    {
        try
        {
            string[] a = File.ReadAllText(file, Encoding.UTF8).Trim().Replace("\r", "").Split('\n');
            return string.Join("\n", a, Math.Max(0, a.Length - lines), Math.Min(lines, a.Length));
        }
        catch (Exception) { return ""; }
    }

    // Параметр командной строки по правилам Windows: кавычки и обратные косые черты перед ними
    static string Quote(string s)
    {
        if (s.Length > 0 && s.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return s;
        var b = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in s)
        {
            if (c == '\\') { slashes++; continue; }
            b.Append('\\', c == '"' ? slashes * 2 + 1 : slashes).Append(c);
            slashes = 0;
        }
        return b.Append('\\', slashes * 2).Append('"').ToString();
    }

    // ---------------------------------------------------------------- Windows
    const uint Error = 0x10, YesNo = 0x24;
    const int Yes = 6, Running = -1;

    static int Box(string text, uint flags) { return MessageBoxW(IntPtr.Zero, text, Name, flags | 0x10000); }

    // Запускает программу без окна, вывод идёт прямо в файл (а не в канал: плеер пишет туда и после выхода этой программы).
    // Возвращает код выхода или Running, если через 8 секунд она ещё работает.
    static int Run(string exe, StringBuilder line, string dir, string log)
    {
        var sa = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), Inherit = 1 };
        IntPtr file = CreateFileW(log, 0x40000000, 3, ref sa, 2, 0x80, IntPtr.Zero);   // запись, общий доступ, создать заново
        var si = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)) };
        if (file != new IntPtr(-1)) { si.Flags = 0x100; si.StdOutput = file; si.StdError = file; }
        ProcessInformation pi;
        try
        {
            if (!CreateProcessW(exe, line, IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, dir, ref si, out pi)) throw new Win32Exception();
        }
        finally { if (file != new IntPtr(-1)) CloseHandle(file); }
        try
        {
            if (WaitForSingleObject(pi.Process, 8000) != 0) return Running;
            uint code;
            return GetExitCodeProcess(pi.Process, out code) && code == 0 ? 0 : 1;
        }
        finally { CloseHandle(pi.Thread); CloseHandle(pi.Process); }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes { public int Size; public IntPtr Descriptor; public int Inherit; }

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo
    {
        public int Size; public IntPtr Reserved, Desktop, Title; public int X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        public short Show, Reserved2; public IntPtr Reserved3, StdInput, StdOutput, StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr Process, Thread; public int ProcessId, ThreadId; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int MessageBoxW(IntPtr owner, string text, string caption, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, ref SecurityAttributes sa, uint mode, uint attrs, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string exe, StringBuilder line, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref StartupInfo si, out ProcessInformation pi);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
}
