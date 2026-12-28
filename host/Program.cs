using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    const string PIPE_NAME = "Sidelight.argv";
    const int DEFAULT_PORT = 47821;
    const string DOC_KEY = "sidelight.doc.v1";
    const int MaxExternalUrlLength = 4096;

    static int port = DEFAULT_PORT;
    static string wwwRoot;
    static TcpListener listener;
    static string baseDir = AppDomain.CurrentDomain.BaseDirectory;
    static string logPath = Path.Combine(baseDir, "host.log");
    static Form form;
    static WebView2 web;
    static Mutex heldMutex;
    static string scriptId;
    static string pendingFile;

    // 转发队列：WebView2 没就绪或正在导航时收到的路径先排队，导航完成后重放。
    static readonly Queue<string> forwardQueue = new Queue<string>();
    static bool navReady;
    static bool argvOpened;
    static bool portableDataDir;
    static string fatalInitError;

    // 页面 requestFullscreen（F11）时 WebView2 只报告「里面有全屏元素」，窗口本身要宿主自己进全屏。
    static bool hostFullScreen;
    static FormWindowState savedWindowState = FormWindowState.Normal;
    static Rectangle savedWindowBounds = Rectangle.Empty;

    // /__doc 与写回：只认 argv / 单实例转发打开的这一个文件；页面永远拿不到路径。
    static string currentPath;
    static DocMeta currentMeta;
    static int currentDocErrorStatus;
    static string currentDocErrorCode;
    static readonly Dictionary<string, string> saveResults = new Dictionary<string, string>();
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };

    // issue #5：Git 由系统安装的 git 子进程完成。页面只能调用下方的固定动作并带上工作区 token，
    // 仓库根路径与命令参数都留在宿主，不接收页面传来的路径、远程地址或任意参数。
    // Sidelight 不打包、不下载、不安装 Git，也不保存凭据。
    const int GitTimeoutMs = 30000;
    const int MaxGitOutputBytes = 512 * 1024;
    const int MaxGitDetailChars = 2400;
    const int MaxGitMessageLength = 4096;
    static int gitBusy;

    // 宿主工作区：页面只拿随机 token，根路径留在宿主。workspaces.json 记最近 8 个 token → root，
    // 另有一个独立的 last 记录（root/token/树内路径）；last 不参与 8 个 token 的淘汰，也不依赖页面 localStorage。
    const int MaxWorkspaceFileBytes = 24 * 1024 * 1024;
    const int MaxWorkspaceListEntries = 5000;
    const int MaxWorkspacePathLength = 1024;
    const int MaxWorkspaceRemembered = 8;
    static readonly Dictionary<string, string> workspaceRoots = new Dictionary<string, string>(StringComparer.Ordinal);
    static readonly List<string> workspaceOrder = new List<string>();
    static string workspacesPath;
    class LastWorkspaceState
    {
        public string Root;
        public string Token;
        public string Path;
    }
    static LastWorkspaceState lastWorkspace;

    // 关窗三选一：await 页面 dirty 后问一次；closePending 防重入，5 s 无答案只保留窗口。
    static Form mainForm;
    static bool closeConfirmed;
    static bool closePending;
    static System.Windows.Forms.Timer closeTimer;
    static readonly System.Text.RegularExpressions.Regex UnsafeKey =
        new System.Text.RegularExpressions.Regex(@"[^a-zA-Z0-9\u4e00-\u9fa5_-]");

    // 最近打开：状态目录、recent.json、内存表；页面只拿哈希 id，不拿路径。
    class RecentItem
    {
        public string Id;
        public string Path;
        public string Name;
        public string Dir;
        public long Seq;
        public long OpenedAt;
        public long Size;
        public long Mtime;
    }

    static string stateDir;
    static string stateKind = "none";
    static string recentPath;
    static List<RecentItem> recentItems = new List<RecentItem>();
    static long recentSeq;
    static List<RecentItem> recentSnapshot;
    static string recentLastError;

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length >= 4 && args[0] == "--git-selftest")
        {
            RunGitSelfTest(args);
            return;
        }
        if (args.Length >= 3 && args[0] == "--workspace-selftest")
        {
            RunWorkspaceSelfTest(args);
            return;
        }
        if (args.Length == 1 && args[0] == "--version")
        {
            Version v = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version;
            Console.Out.WriteLine(v.Major + "." + v.Minor + "." + v.Build);
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        MigrateLog();
        InitState();
        Log("start args=" + string.Join(" | ", Array.ConvertAll(args, new Converter<string, string>(LogPath))));

        pendingFile = args.Length > 0 ? Resolve(args[0]) : null;

        // 单实例：优先全局命名对象，被拒绝时退回会话级。拿不到就把 argv 转给第一个实例。
        foreach (string candidate in new string[] { @"Global\Sidelight", @"Local\Sidelight" })
        {
            try
            {
                bool created;
                Mutex m = new Mutex(true, candidate, out created);
                if (created)
                {
                    heldMutex = m;
                    Log("primary mutex=" + candidate);
                    if (pendingFile != null) SetCurrentDoc(pendingFile);
                    break;
                }
                m.Close();
                Log("secondary mutex=" + candidate);
                break;
            }
            catch (UnauthorizedAccessException)
            {
                Log("mutex denied " + candidate);
            }
            catch (Exception ex)
            {
                Log("mutex error " + candidate + " " + ex.Message);
            }
        }

        if (heldMutex == null)
        {
            Forward(pendingFile);
            Log("forwarded, exit");
            return;
        }

        string www = Path.Combine(baseDir, "www");
        if (!File.Exists(Path.Combine(www, "index.html")))
        {
            Log("startup failed reason=no-www file=" + LogPath(Path.Combine(www, "index.html")));
            RunErrorForm("缺少运行文件 www/index.html。请重新解压完整的 zip。日志：" + logPath);
            return;
        }

        StartLoopback(www);

        string dataDir = ResolveUserDataDir();
        if (dataDir == null)
        {
            RunErrorForm("无法创建 WebView2 数据目录。请把程序放到可写目录，或检查 %LOCALAPPDATA% 与 %TEMP% 的权限。日志：" + logPath);
            return;
        }

        form = new Form();
        form.Text = portableDataDir ? "Sidelight（便携数据目录）" : "Sidelight";
        form.Width = 1280;
        form.Height = 820;
        form.StartPosition = FormStartPosition.CenterScreen;
        form.BackColor = Color.White;
        try
        {
            string iconFile = Path.Combine(baseDir, "sidelight.ico");
            if (File.Exists(iconFile)) form.Icon = new Icon(iconFile);
        }
        catch (Exception)
        {
            // 图标坏了不挡启动，退回默认图标。
        }

        web = new WebView2();
        web.Dock = DockStyle.Fill;
        form.Controls.Add(web);

        form.Load += delegate { InitWebView(www, dataDir); };
        form.Shown += delegate { StartPipeServer(); };
        mainForm = form;
        form.FormClosing += OnFormClosing;
        form.FormClosed += delegate { Log("form closed"); };

        Application.Run(form);
        GC.KeepAlive(heldMutex);
        if (fatalInitError != null)
        {
            RunErrorForm(fatalInitError);
        }
        Log("exit");
    }

    // 长路径：已是 \\?\ 前缀原样返回；否则先求绝对路径，长度 ≥240 时加 \\?\ 前缀。
    // 依赖 Sidelight.exe.config 的 UseLegacyPathHandling=false / BlockLongPaths=false，
    // 以及 app.manifest 的 longPathAware=true（不带前缀的 300 字符路径也靠它）。
    static string Resolve(string arg)
    {
        if (arg.StartsWith(@"\\?\")) return arg;
        string full;
        try { full = Path.GetFullPath(arg); }
        catch { full = arg; }
        if (full.Length >= 240 && !full.StartsWith(@"\\?\")) return @"\\?\" + full;
        return full;
    }

    static readonly Dictionary<string, string> MimeMap = BuildMimeMap();

    static Dictionary<string, string> BuildMimeMap()
    {
        Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        map[".html"] = "text/html; charset=utf-8";
        map[".css"] = "text/css; charset=utf-8";
        map[".js"] = "text/javascript; charset=utf-8";
        map[".woff2"] = "font/woff2";
        map[".svg"] = "image/svg+xml";
        map[".png"] = "image/png";
        map[".ico"] = "image/x-icon";
        map[".json"] = "application/json; charset=utf-8";
        // `/__asset` 要回源的位图（第 57 轮 B-004）：不补这几种，单文件打开的 jpg/webp 只能 404
        map[".jpg"] = "image/jpeg";
        map[".jpeg"] = "image/jpeg";
        map[".webp"] = "image/webp";
        map[".gif"] = "image/gif";
        map[".bmp"] = "image/bmp";
        return map;
    }

    // `/__asset` 只发这几种位图：SVG 能在宿主 origin 里跑脚本，不给它开口子
    static readonly HashSet<string> AssetImageExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp",
    };

    // 固定回环端口：origin 恒定，localStorage 才能跨启动保留；端口被占就失败，不换端口、不回退虚拟主机。
    static void StartLoopback(string wwwPath)
    {
        wwwRoot = wwwPath;
        string overridePort = Environment.GetEnvironmentVariable("SIDELIGHT_PORT");
        int parsed;
        if (!string.IsNullOrEmpty(overridePort) && int.TryParse(overridePort, out parsed) && parsed > 0 && parsed < 65536)
        {
            port = parsed;
            Log("loopback port override " + port);
        }
        try
        {
            listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
        }
        catch (Exception ex)
        {
            Log("loopback port busy " + port + " " + ex.Message);
            RunErrorForm("端口 " + port + " 被占用，请关闭占用它的程序后重开。日志：" + logPath);
            return;
        }
        Thread thread = new Thread(AcceptLoop);
        thread.IsBackground = true;
        thread.Start();
        Log("loopback listening port=" + port);
    }

    static void AcceptLoop()
    {
        while (true)
        {
            try
            {
                TcpClient client = listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(delegate(object state) { HandleClient((TcpClient)state); }, client);
            }
            catch (Exception ex)
            {
                Log("loopback accept failed " + ex.Message);
                Thread.Sleep(200);
            }
        }
    }

    static void HandleClient(TcpClient client)
    {
        try
        {
            using (client)
            using (NetworkStream stream = client.GetStream())
            {
                client.ReceiveTimeout = 5000;
                StreamReader reader = new StreamReader(stream, Encoding.ASCII, false, 1024, true);
                string requestLine = reader.ReadLine();
                if (string.IsNullOrEmpty(requestLine)) return;
                int guard = 0;
                string headerLine;
                string host = null;
                while (guard++ < 100 && !string.IsNullOrEmpty(headerLine = reader.ReadLine()))
                {
                    if (headerLine.StartsWith("Host:", StringComparison.OrdinalIgnoreCase))
                    {
                        host = headerLine.Substring(5).Trim();
                    }
                }

                string[] parts = requestLine.Split(' ');
                if (parts.Length < 2)
                {
                    WriteResponse(stream, 400, null, null, false);
                    return;
                }
                string method = parts[0].ToUpperInvariant();
                string target = parts[1];
                bool head = method == "HEAD";
                if (method != "GET" && !head)
                {
                    Log("loopback refused path=" + target + " reason=method");
                    WriteResponse(stream, 405, null, null, head);
                    return;
                }

                int query = target.IndexOf('?');
                string rawTarget = target;
                if (query >= 0) target = target.Substring(0, query);
                if (target == "/__doc")
                {
                    HandleDocRequest(stream, method, host);
                    return;
                }
                if (target == "/__asset")
                {
                    // 要原始 target：`path` 里的 `/` 已经过百分号编码，截掉 query 就拿不到
                    HandleAssetRequest(stream, method, host, rawTarget);
                    return;
                }
                if (target == "/__draft")
                {
                    HandleDraftRequest(stream, method, host);
                    return;
                }
                if (target == "/__recent")
                {
                    HandleRecentRequest(stream, method, host);
                    return;
                }
                if (target == "/__annotations")
                {
                    HandleAnnotationsRequest(stream, method, host);
                    return;
                }
                if (target.Length == 0 || target == "/") target = "/index.html";

                string decoded;
                try { decoded = Uri.UnescapeDataString(target); }
                catch (Exception)
                {
                    Log("loopback refused path=" + target + " reason=bad-escape");
                    WriteResponse(stream, 400, null, null, head);
                    return;
                }

                string reason = null;
                if (decoded.IndexOf('\\') >= 0) reason = "backslash";
                else if (decoded.IndexOf("..", StringComparison.Ordinal) >= 0) reason = "dotdot";
                else if (decoded.IndexOf(':') >= 0) reason = "drive-or-colon";
                else if (decoded.StartsWith("//")) reason = "unc";
                if (reason != null)
                {
                    Log("loopback refused path=" + target + " reason=" + reason);
                    WriteResponse(stream, 403, null, null, head);
                    return;
                }

                string rel = decoded.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
                string full;
                try { full = Path.GetFullPath(Path.Combine(wwwRoot, rel)); }
                catch (Exception)
                {
                    Log("loopback refused path=" + target + " reason=bad-path");
                    WriteResponse(stream, 400, null, null, head);
                    return;
                }
                string rootFull = Path.GetFullPath(wwwRoot);
                string prefix = rootFull.EndsWith(Path.DirectorySeparatorChar.ToString())
                    ? rootFull
                    : rootFull + Path.DirectorySeparatorChar;
                if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                {
                    Log("loopback refused path=" + target + " reason=outside-root");
                    WriteResponse(stream, 403, null, null, head);
                    return;
                }

                string mime;
                if (!MimeMap.TryGetValue(Path.GetExtension(full), out mime))
                {
                    Log("loopback refused path=" + target + " reason=extension");
                    WriteResponse(stream, 404, null, null, head);
                    return;
                }
                if (!File.Exists(full))
                {
                    WriteResponse(stream, 404, null, null, head);
                    return;
                }

                byte[] body = File.ReadAllBytes(full);
                WriteResponse(stream, 200, mime, body, head);
            }
        }
        catch (Exception ex)
        {
            Log("loopback handler failed " + ex.Message);
        }
    }

    class DocException : Exception
    {
        public int Status;
        public string Code;
        public DocException(int status, string code) : base(code) { Status = status; Code = code; }
    }

    class DocMeta
    {
        public string Encoding;
        public bool Bom;
        public string Eol;
        public bool EndsWithNewline;
        public int LineCount;
        public long Size;
        public long Mtime;
        public string Text;
        public string[] LineEols;
    }

    static readonly Encoding StrictUtf8 = new UTF8Encoding(false, true);
    static readonly Encoding StrictGbk = Encoding.GetEncoding(936, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);

    static byte[] BuildErrorJson(string code)
    {
        Dictionary<string, object> msg = new Dictionary<string, object>();
        msg["v"] = 1;
        msg["ok"] = false;
        msg["error"] = code;
        return Encoding.UTF8.GetBytes(json.Serialize(msg));
    }

    static string EncodeError(string id, string error)
    {
        Dictionary<string, object> msg = new Dictionary<string, object>();
        msg["v"] = 1;
        msg["type"] = "save-result";
        msg["id"] = id;
        msg["ok"] = false;
        msg["error"] = error;
        return json.Serialize(msg);
    }

    static string EncodeOk(string id, long bytes, long mtime)
    {
        Dictionary<string, object> msg = new Dictionary<string, object>();
        msg["v"] = 1;
        msg["type"] = "save-result";
        msg["id"] = id;
        msg["ok"] = true;
        msg["bytes"] = bytes;
        msg["mtime"] = mtime;
        return json.Serialize(msg);
    }

    // 打开（argv 或转发）时抓一份 LF 文本与元数据：写回时以它做「不改不写」与 EOL/mtime 基准。
    static void SetCurrentDoc(string path)
    {
        currentPath = path;
        currentMeta = null;
        currentDocErrorCode = null;
        currentDocErrorStatus = 0;
        saveResults.Clear();
        try
        {
            currentMeta = ReadDocMeta(path);
            Log("doc open file=" + SafeFileName(path) + " encoding=" + currentMeta.Encoding + " eol=" + currentMeta.Eol + " size=" + currentMeta.Size);
        }
        catch (DocException ex)
        {
            currentDocErrorStatus = ex.Status;
            currentDocErrorCode = ex.Code;
            Log("doc open failed file=" + SafeFileName(path) + " error=" + ex.Code);
        }
        catch (Exception ex)
        {
            currentDocErrorStatus = 500;
            currentDocErrorCode = "IO";
            Log("doc open failed " + ex.GetType().Name);
        }
    }

    static DocMeta ReadDocMeta(string path)
    {
        string resolved = Resolve(path);
        if (Directory.Exists(resolved)) throw new DocException(409, "FILE_GONE");
        long before = File.GetLastWriteTimeUtc(resolved).Ticks;
        byte[] bytes;
        try { bytes = File.ReadAllBytes(resolved); }
        catch (FileNotFoundException) { throw new DocException(409, "FILE_GONE"); }
        catch (DirectoryNotFoundException) { throw new DocException(409, "FILE_GONE"); }
        catch (UnauthorizedAccessException) { throw new DocException(409, "FILE_GONE"); }
        catch (IOException) { throw new DocException(409, "FILE_GONE"); }
        if (bytes.Length > 32L * 1024 * 1024) throw new DocException(413, "TOO_LARGE");

        DocMeta meta = new DocMeta();
        meta.Size = bytes.Length;
        meta.Bom = false;
        string text;
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
        {
            meta.Encoding = "utf-8";
            meta.Bom = true;
            text = DecodeStrict(StrictUtf8, bytes, 3);
        }
        else if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
        {
            meta.Encoding = "utf-16le";
            meta.Bom = true;
            text = DecodeStrict(new UnicodeEncoding(false, false, true), bytes, 2);
        }
        else if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
        {
            meta.Encoding = "utf-16be";
            meta.Bom = true;
            text = DecodeStrict(new UnicodeEncoding(true, false, true), bytes, 2);
        }
        else
        {
            try
            {
                text = StrictUtf8.GetString(bytes);
                meta.Encoding = "utf-8";
            }
            catch (DecoderFallbackException)
            {
                try
                {
                    text = StrictGbk.GetString(bytes);
                    meta.Encoding = "gbk";
                }
                catch (DecoderFallbackException)
                {
                    throw new DocException(409, "ENCODING");
                }
            }
        }
        if (text.IndexOf('\u0000') >= 0) throw new DocException(409, "ENCODING");

        List<string> lineEols = new List<string>();
        for (int index = 0; index < text.Length; index++)
        {
            if (text[index] != '\n') continue;
            lineEols.Add(index > 0 && text[index - 1] == '\r' ? "crlf" : "lf");
        }
        int crlfCount = 0;
        foreach (string eol in lineEols) if (eol == "crlf") crlfCount++;
        meta.LineEols = lineEols.ToArray();
        if (crlfCount > 0 && crlfCount < lineEols.Count) meta.Eol = "mixed";
        else if (crlfCount > 0) meta.Eol = "crlf";
        else meta.Eol = "lf";
        meta.EndsWithNewline = text.EndsWith("\n");
        meta.Text = text.Replace("\r\n", "\n");
        meta.LineCount = meta.Text.Split('\n').Length;
        meta.Mtime = File.GetLastWriteTimeUtc(resolved).Ticks;
        if (meta.Mtime != before || new FileInfo(resolved).Length != meta.Size)
            throw new DocException(409, "PATH_CHANGED");
        return meta;
    }

    static string DecodeStrict(Encoding encoding, byte[] bytes, int offset)
    {
        try { return encoding.GetString(bytes, offset, bytes.Length - offset); }
        catch (DecoderFallbackException) { throw new DocException(409, "ENCODING"); }
    }

    static byte[] BuildDocJson(DocMeta meta)
    {
        return Encoding.UTF8.GetBytes(json.Serialize(DocumentPayload(meta)));
    }

    static Dictionary<string, object> DocumentPayload(DocMeta meta)
    {
        Dictionary<string, object> doc = new Dictionary<string, object>();
        doc["v"] = 1;
        doc["ok"] = true;
        doc["fileName"] = SafeFileName(currentPath);
        string file = NormalizePath(currentPath);
        doc["docId"] = IdFor(file);
        LastWorkspaceState last = lastWorkspace;
        if (last != null)
        {
            string prefix = NormalizePath(last.Root).TrimEnd('\\') + "\\";
            if (file.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                string path = file.Substring(prefix.Length).Replace('\\', '/');
                string resolved;
                if (ResolveWorkspacePath(last.Root, path, out resolved, false) == null)
                {
                    doc["workspaceToken"] = last.Token;
                    doc["workspacePath"] = path;
                }
            }
        }
        doc["encoding"] = meta.Encoding;
        doc["bom"] = meta.Bom;
        doc["eol"] = meta.Eol;
        doc["endsWithNewline"] = meta.EndsWithNewline;
        doc["lineCount"] = meta.LineCount;
        doc["size"] = meta.Size;
        doc["mtime"] = meta.Mtime;
        try { doc["readOnly"] = (File.GetAttributes(Resolve(currentPath)) & FileAttributes.ReadOnly) != 0; }
        catch (Exception) { doc["readOnly"] = true; }
        doc["text"] = meta.Text;
        return doc;
    }

    static string ReloadDocument(Dictionary<string, object> message)
    {
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["v"] = 1;
        reply["id"] = Str(message, "id");
        reply["type"] = "doc-reload-result";
        reply["ok"] = false;
        try
        {
            if (currentPath == null || Str(message, "docId") != IdFor(NormalizePath(currentPath)))
                reply["error"] = "PATH_CHANGED";
            else
            {
                DocMeta fresh = ReadDocMeta(currentPath);
                if (fresh.Text.Length > 6 * 1024 * 1024) throw new DocException(413, "TOO_LARGE");
                reply["doc"] = DocumentPayload(fresh);
                reply["ok"] = true;
                string serialized = json.Serialize(reply);
                currentMeta = fresh;
                currentDocErrorCode = null;
                currentDocErrorStatus = 0;
                saveResults.Clear();
                return serialized;
            }
        }
        catch (DocException ex) { reply["error"] = ex.Code; }
        catch { reply["error"] = "IO"; }
        reply.Remove("doc");
        reply["ok"] = false;
        return json.Serialize(reply);
    }

    // GET /__doc：只认 127.0.0.1:47821 的 Host；不返回完整路径，不加 CORS 头。
    static void HandleDocRequest(NetworkStream stream, string method, string host)
    {
        if (method != "GET")
        {
            WriteResponse(stream, 405, null, null, false);
            return;
        }
        if (!string.Equals(host, "127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
        {
            Log("doc refused reason=host host=" + host);
            WriteResponse(stream, 403, null, null, false);
            return;
        }
        byte[] body;
        int status = 200;
        if (currentPath == null)
        {
            status = 404;
            body = BuildErrorJson("NO_DOC");
        }
        else if (currentDocErrorCode != null)
        {
            status = currentDocErrorStatus > 0 ? currentDocErrorStatus : 409;
            body = BuildErrorJson(currentDocErrorCode);
        }
        else
        {
            body = BuildDocJson(currentMeta);
        }
        WriteResponse(stream, status, "application/json; charset=utf-8", body, false);
    }

    // 从原始请求目标里取查询参数：不做解码，交给调用方统一 UnescapeDataString
    static string QueryParam(string target, string name)
    {
        int query = target.IndexOf('?');
        if (query < 0) return null;
        foreach (string pair in target.Substring(query + 1).Split('&'))
        {
            int eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            if (!string.Equals(pair.Substring(0, eq), name, StringComparison.OrdinalIgnoreCase)) continue;
            return pair.Substring(eq + 1);
        }
        return null;
    }

    // GET /__asset?path=assets%2F%E5%9B%BE%201.jpg：宿主单文件打开时没有目录句柄，
    // 正文里的相对图由这里回源。只从「当前文档所在目录」往下取图，与 /__doc 同一套 Host 校验；
    // 不加 CORS 头、不回完整路径、不缓存（WriteResponse 统一 no-store）。
    static void HandleAssetRequest(NetworkStream stream, string method, string host, string rawTarget)
    {
        bool head = method == "HEAD";
        if (method != "GET" && !head)
        {
            WriteResponse(stream, 405, null, null, head);
            return;
        }
        if (!string.Equals(host, "127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
        {
            Log("asset refused reason=host host=" + host);
            WriteResponse(stream, 403, null, null, head);
            return;
        }
        if (currentPath == null)
        {
            WriteResponse(stream, 404, null, null, head);
            return;
        }
        string raw = QueryParam(rawTarget, "path");
        if (raw == null)
        {
            Log("asset refused reason=no-path");
            WriteResponse(stream, 400, null, null, head);
            return;
        }
        string rel;
        try { rel = Uri.UnescapeDataString(raw); }
        catch (Exception)
        {
            Log("asset refused reason=bad-escape");
            WriteResponse(stream, 400, null, null, head);
            return;
        }
        string reason = null;
        if (rel.Length == 0) reason = "empty";
        else if (rel.StartsWith("/")) reason = "absolute";
        else if (rel.IndexOf('\\') >= 0) reason = "backslash";
        else if (rel.IndexOf("..", StringComparison.Ordinal) >= 0) reason = "dotdot";
        else if (rel.IndexOf(':') >= 0) reason = "colon";
        if (reason != null)
        {
            Log("asset refused path=" + raw + " reason=" + reason);
            WriteResponse(stream, 403, null, null, head);
            return;
        }

        string docDir;
        try { docDir = Path.GetDirectoryName(Resolve(currentPath)); }
        catch (Exception) { docDir = null; }
        if (string.IsNullOrEmpty(docDir))
        {
            WriteResponse(stream, 404, null, null, head);
            return;
        }
        string dirFull;
        string full;
        try
        {
            dirFull = Path.GetFullPath(docDir);
            string relOs = rel.Replace('/', Path.DirectorySeparatorChar);
            full = Path.GetFullPath(Path.Combine(dirFull, relOs));
        }
        catch (Exception)
        {
            Log("asset refused path=" + raw + " reason=bad-path");
            WriteResponse(stream, 400, null, null, head);
            return;
        }
        string prefix = dirFull.EndsWith(Path.DirectorySeparatorChar.ToString())
            ? dirFull
            : dirFull + Path.DirectorySeparatorChar;
        if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        {
            Log("asset refused path=" + raw + " reason=outside-doc-dir");
            WriteResponse(stream, 403, null, null, head);
            return;
        }

        string extension = Path.GetExtension(full);
        string mime;
        if (!AssetImageExtensions.Contains(extension) || !MimeMap.TryGetValue(extension, out mime))
        {
            Log("asset refused path=" + raw + " reason=extension");
            WriteResponse(stream, 404, null, null, head);
            return;
        }
        byte[] body;
        try { body = File.ReadAllBytes(full); }
        catch (Exception ex)
        {
            Log("asset miss path=" + raw + " " + ex.GetType().Name);
            WriteResponse(stream, 404, null, null, head);
            return;
        }
        WriteResponse(stream, 200, mime, body, head);
    }

    static void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        CoreWebView2 senderCore = sender as CoreWebView2;
        try
        {
            string expected = "http://127.0.0.1:" + port + "/index.html";
            if (!string.Equals(e.Source, expected, StringComparison.OrdinalIgnoreCase))
            {
                Log("save rejected reason=source source=" + e.Source);
                return;
            }
            Dictionary<string, object> msg = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
            if (msg == null || !msg.ContainsKey("v") || Convert.ToInt32(msg["v"]) != 1) return;
            string type = msg.ContainsKey("type") ? Convert.ToString(msg["type"]) : null;
            if (type == "doc-reload")
            {
                senderCore.PostWebMessageAsJson(ReloadDocument(msg));
                return;
            }
            if (type == "forget")
            {
                currentPath = null;
                currentMeta = null;
                currentDocErrorCode = null;
                currentDocErrorStatus = 0;
                Log("doc forgotten");
                return;
            }
            if (type == "draft-save" || type == "draft-clear" || type == "close-answer")
            {
                HandleDraftMessage(senderCore, type, msg);
                return;
            }
            if (type == "annotations-save")
            {
                HandleAnnotationsMessage(senderCore, msg);
                return;
            }
            if (type == "open-recent" || type == "recent-remove" || type == "recent-clear" || type == "recent-restore")
            {
                HandleRecentMessage(senderCore, type, msg);
                return;
            }
            if (type == "openExternal")
            {
                HandleOpenExternal(senderCore, msg);
                return;
            }
            if (type == "git-inspect" || type == "git-init" || type == "git-commit" || type == "git-pull" || type == "git-push")
            {
                HandleGitMessage(senderCore, type, msg);
                return;
            }
            if (type == "workspace-open" || type == "workspace-restore" || type == "workspace-restore-last" ||
                type == "workspace-touch" || type == "workspace-list" ||
                type == "workspace-read" || type == "workspace-write" || type == "workspace-create" ||
                type == "workspace-delete" || type == "workspace-recycle" || type == "workspace-rename" || type == "workspace-stat" ||
                type == "workspace-same")
            {
                HandleWorkspaceMessage(senderCore, type, msg);
                return;
            }
            if (type != "save") return;

            string id = msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : Guid.NewGuid().ToString("N");
            if (msg.ContainsKey("path") || msg.ContainsKey("fileName") || msg.ContainsKey("file"))
            {
                Log("save rejected error=BAD_REQUEST file=" + SafeFileName(currentPath));
                if (senderCore != null) senderCore.PostWebMessageAsJson(EncodeError(id, "BAD_REQUEST"));
                return;
            }
            if (saveResults.ContainsKey(id))
            {
                if (senderCore != null) senderCore.PostWebMessageAsJson(saveResults[id]);
                return;
            }
            string text = msg.ContainsKey("text") ? Convert.ToString(msg["text"]) : null;
            if (text == null)
            {
                if (senderCore != null) senderCore.PostWebMessageAsJson(EncodeError(id, "BAD_REQUEST"));
                return;
            }
            string result = SaveDocument(id, text);
            if (saveResults.Count > 50) saveResults.Clear();
            saveResults[id] = result;
            if (senderCore != null) senderCore.PostWebMessageAsJson(result);
        }
        catch (Exception ex)
        {
            Log("save message failed " + ex.GetType().Name);
        }
    }

    // 来源链接：只允许绝对 http/https URI，用系统默认浏览器打开；不接受任意命令与协议。
    static bool TryGetExternalUri(string raw, out Uri uri)
    {
        uri = null;
        if (string.IsNullOrEmpty(raw) || raw.Length > MaxExternalUrlLength) return false;
        Uri parsed;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out parsed)) return false;
        if (!string.Equals(parsed.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)
            && !string.Equals(parsed.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)) return false;
        if (string.IsNullOrEmpty(parsed.Host)) return false;
        uri = parsed;
        return true;
    }

    static void HandleOpenExternal(CoreWebView2 page, Dictionary<string, object> msg)
    {
        string rawId = msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : null;
        string id = string.IsNullOrEmpty(rawId) || rawId.Length > 128 ? Guid.NewGuid().ToString("N") : rawId;
        string raw = msg.ContainsKey("url") ? Convert.ToString(msg["url"]) : null;
        Uri uri;
        if (!TryGetExternalUri(raw, out uri))
        {
            Log("openExternal rejected reason=uri id=" + id);
            PostOpenResult(page, id, false, "INVALID_URL");
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            Log("openExternal ok");
            PostOpenResult(page, id, true, null);
        }
        catch (Exception ex)
        {
            Log("openExternal failed " + ex.GetType().Name);
            PostOpenResult(page, id, false, "OPEN_FAILED");
        }
    }

    static void PostOpenResult(CoreWebView2 page, string id, bool ok, string error)
    {
        if (page == null) return;
        Dictionary<string, object> msg = new Dictionary<string, object>();
        msg["v"] = 1;
        msg["type"] = "open-result";
        msg["id"] = id;
        msg["ok"] = ok;
        if (!ok) msg["error"] = error ?? "OPEN_FAILED";
        page.PostWebMessageAsJson(json.Serialize(msg));
    }

    // ---------- 宿主工作区（原生文件夹 + token 文件操作）----------
    // 安全边界：
    // 1. 根路径来自系统文件夹选择器，只存在宿主内存与 stateDir/workspaces.json；页面只拿随机 token，不拿绝对路径。
    // 2. 页面只能发固定 type；路径一律是工作区相对路径（/ 分隔），宿主逐段校验并 canonicalize 到根内。
    // 3. 拒绝 ..、绝对路径、反斜杠、盘符/ADS 冒号、控制字符、尾部点/空格、Windows 保留设备名、越界与 reparse point（符号链接/目录联接）。
    // 4. 输出/输入限制：单文件读写 24 MiB、单目录 5000 项、相对路径 1024 字符；写文件走同目录临时文件 + 原子替换。
    // 5. 不提供任意命令执行；删除/改名只接受 token + 相对路径。

    static bool IsValidWorkspaceToken(string token)
    {
        if (string.IsNullOrEmpty(token) || token.Length != 64) return false;
        foreach (char ch in token)
        {
            bool hex = (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
            if (!hex) return false;
        }
        return true;
    }

    static string NewWorkspaceToken()
    {
        byte[] bytes = new byte[32];
        using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        StringBuilder sb = new StringBuilder(64);
        foreach (byte b in bytes) sb.Append(b.ToString("x2"));
        return sb.ToString();
    }

    static long UnixMs(DateTime utc)
    {
        DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        return (long)(utc.ToUniversalTime() - epoch).TotalMilliseconds;
    }

    static string WorkspaceDisplayName(string root)
    {
        try
        {
            string trimmed = root.TrimEnd('\\', '/');
            string name = Path.GetFileName(trimmed);
            if (!string.IsNullOrEmpty(name)) return name;
        }
        catch (Exception) { }
        return "本地磁盘";
    }

    static string NormalizeWorkspaceRoot(string selected)
    {
        string resolved = Resolve(selected);
        string full = Path.GetFullPath(resolved);
        string pathRoot = Path.GetPathRoot(full);
        if (!string.Equals(full, pathRoot, StringComparison.OrdinalIgnoreCase))
        {
            full = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }
        return full;
    }

    static void LoadWorkspaces()
    {
        workspaceRoots.Clear();
        workspaceOrder.Clear();
        lastWorkspace = null;
        if (workspacesPath == null || !File.Exists(workspacesPath)) return;
        try
        {
            Dictionary<string, object> doc = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(workspacesPath, Encoding.UTF8));
            if (doc == null) return;
            object itemsObj;
            if (doc.TryGetValue("items", out itemsObj))
            {
                // 注意：JavaScriptSerializer.Deserialize<Dictionary<string, object>> 把 JSON 数组反序列化成
                // ArrayList（不是 object[]）；旧代码只认 object[]，导致重启后最近 token 一个都读不回来。
                System.Collections.IList items = itemsObj as System.Collections.IList;
                if (items != null)
                {
                    foreach (object raw in items)
                    {
                        Dictionary<string, object> row = raw as Dictionary<string, object>;
                        if (row == null) continue;
                        string token = row.ContainsKey("token") ? Convert.ToString(row["token"]) : null;
                        string path = row.ContainsKey("path") ? Convert.ToString(row["path"]) : null;
                        if (!IsValidWorkspaceToken(token) || string.IsNullOrEmpty(path) || workspaceRoots.ContainsKey(token)) continue;
                        if (workspaceOrder.Count >= MaxWorkspaceRemembered) break;
                        workspaceRoots[token] = path;
                        workspaceOrder.Add(token);
                    }
                }
            }
            // last 独立读取并做语法校验；坏掉的 last 只忽略它自己，不拖垮上面已经读出的 token 表。
            object lastObj;
            if (doc.TryGetValue("last", out lastObj))
            {
                Dictionary<string, object> row = lastObj as Dictionary<string, object>;
                if (row != null)
                {
                    string token = row.ContainsKey("token") ? Convert.ToString(row["token"]) : null;
                    string root = row.ContainsKey("root") ? Convert.ToString(row["root"]) : null;
                    string path = row.ContainsKey("path") ? Convert.ToString(row["path"]) : "";
                    if (path == null) path = "";
                    try
                    {
                        if (!IsValidWorkspaceToken(token) || string.IsNullOrEmpty(root) || !Path.IsPathRooted(root)) throw new ArgumentException("last");
                        root = NormalizeWorkspaceRoot(root);
                        if (string.IsNullOrEmpty(root) || !Path.IsPathRooted(root)) throw new ArgumentException("last");
                        if (ValidateWorkspaceRelativePath(path, true) != null) path = "";
                        LastWorkspaceState restored = new LastWorkspaceState();
                        restored.Root = root;
                        restored.Token = token;
                        restored.Path = path;
                        lastWorkspace = restored;
                        // 即使 last 不在 items 里（或旧版截断），也补回内存表，token 立即可用。
                        workspaceRoots[token] = root;
                    }
                    catch (Exception ex) { Log("workspace last ignored " + ex.GetType().Name); }
                }
            }
        }
        catch (Exception ex)
        {
            workspaceRoots.Clear();
            workspaceOrder.Clear();
            lastWorkspace = null;
            Log("workspace state load failed " + ex.GetType().Name);
        }
    }

    static void SaveWorkspaces()
    {
        if (workspacesPath == null) return;
        try
        {
            List<object> items = new List<object>();
            foreach (string token in workspaceOrder)
            {
                string path;
                if (!workspaceRoots.TryGetValue(token, out path)) continue;
                Dictionary<string, object> row = new Dictionary<string, object>();
                row["token"] = token;
                row["path"] = path;
                items.Add(row);
            }
            Dictionary<string, object> doc = new Dictionary<string, object>();
            doc["v"] = 1;
            doc["items"] = items;
            if (lastWorkspace != null && IsValidWorkspaceToken(lastWorkspace.Token) && !string.IsNullOrEmpty(lastWorkspace.Root))
            {
                Dictionary<string, object> last = new Dictionary<string, object>();
                last["root"] = lastWorkspace.Root;
                last["token"] = lastWorkspace.Token;
                last["path"] = lastWorkspace.Path ?? "";
                doc["last"] = last;
            }
            // 同目录临时文件 + 原子替换：写到一半断电/崩溃不会留下半截 workspaces.json。
            WorkspaceAtomicWrite(workspacesPath, new UTF8Encoding(false).GetBytes(json.Serialize(doc)));
        }
        catch (Exception ex) { Log("workspace state save failed " + ex.GetType().Name); }
    }

    // workspace-open 成功：登记最近 token，并把 last 设为这个根（path 为空），一次落盘。
    static string RegisterOpenedWorkspace(string root)
    {
        string token = NewWorkspaceToken();
        RememberWorkspace(token, root);
        LastWorkspaceState opened = new LastWorkspaceState();
        opened.Root = root;
        opened.Token = token;
        opened.Path = "";
        lastWorkspace = opened;
        SaveWorkspaces();
        return token;
    }

    // workspace-restore-last：不需要 token。目录被移走/删除时清失效 last（先落盘再回包），保留正文由页面处理。
    static Dictionary<string, object> RestoreLastWorkspace(string id, string type)
    {
        LastWorkspaceState last = lastWorkspace;
        if (last == null || !IsValidWorkspaceToken(last.Token) || string.IsNullOrEmpty(last.Root))
            return WorkspaceReply(id, type, "NO_LAST_WORKSPACE");
        if (!Directory.Exists(last.Root))
        {
            lastWorkspace = null;
            SaveWorkspaces();
            Log("last workspace gone");
            return WorkspaceReply(id, type, "WORKSPACE_GONE");
        }
        RememberWorkspace(last.Token, last.Root);
        Dictionary<string, object> restored = WorkspaceReply(id, type, null);
        restored["token"] = last.Token;
        restored["name"] = WorkspaceDisplayName(last.Root);
        restored["workspaceId"] = IdFor(last.Root);
        restored["path"] = last.Path ?? "";
        return restored;
    }

    // 供 --workspace-selftest 直接调：用固定 token 指向调用方给的临时目录（不经过选择器）。
    static void RegisterWorkspaceForTest(string token, string root)
    {
        workspaceRoots[token] = NormalizeWorkspaceRoot(root);
    }

    static bool IsReservedDeviceName(string part)
    {
        int dot = part.IndexOf('.');
        string stem = (dot >= 0 ? part.Substring(0, dot) : part).TrimEnd(' ');
        string upper = stem.ToUpperInvariant();
        if (upper == "CON" || upper == "PRN" || upper == "AUX" || upper == "NUL") return true;
        if (upper.Length == 4 && (upper.StartsWith("COM") || upper.StartsWith("LPT")) && upper[3] >= '1' && upper[3] <= '9') return true;
        return false;
    }

    // 返回 null 表示合法；否则是错误码。语法先挡一道，canonicalize 与 reparse 检查在 ResolveWorkspacePath。
    static string ValidateWorkspaceRelativePath(string rel, bool allowRoot)
    {
        if (rel == null) return "BAD_REQUEST";
        if (rel.Length == 0) return allowRoot ? null : "INVALID_PATH";
        if (rel.Length > MaxWorkspacePathLength) return "INVALID_PATH";
        if (rel[0] == '/' || rel[rel.Length - 1] == '/') return "INVALID_PATH";
        string[] parts = rel.Split('/');
        foreach (string part in parts)
        {
            if (part.Length == 0 || part.Length > 255) return "INVALID_PATH";
            if (part == "." || part == "..") return "INVALID_PATH";
            if (part.EndsWith(".") || part.EndsWith(" ")) return "INVALID_PATH";
            if (IsReservedDeviceName(part)) return "INVALID_PATH";
            foreach (char ch in part)
            {
                if (ch < 0x20 || ch == 0x7f) return "INVALID_PATH";
                if (ch == '\\' || ch == ':' || ch == '<' || ch == '>' || ch == '"' || ch == '|' || ch == '?' || ch == '*') return "INVALID_PATH";
            }
        }
        return null;
    }

    // canonicalize 到 root 内并逐段拒绝已存在的 reparse point（符号链接/目录联接）；不跟随链接。
    static string ResolveWorkspacePath(string root, object rawPath, out string full, bool allowRoot)
    {
        full = null;
        string rel = rawPath as string;
        if (rel == null) return "BAD_REQUEST";
        string bad = ValidateWorkspaceRelativePath(rel, allowRoot);
        if (bad != null) return bad;
        string rootFull;
        try { rootFull = Path.GetFullPath(root); }
        catch (Exception) { return "INVALID_PATH"; }
        string rootWithSep = rootFull.EndsWith(Path.DirectorySeparatorChar.ToString()) ? rootFull : rootFull + Path.DirectorySeparatorChar;
        if (rel.Length == 0)
        {
            full = rootFull;
            return null;
        }
        string combined;
        try { combined = Path.GetFullPath(Path.Combine(rootWithSep, rel.Replace('/', Path.DirectorySeparatorChar))); }
        catch (Exception) { return "INVALID_PATH"; }
        if (!combined.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase)) return "INVALID_PATH";
        string walk = rootFull;
        foreach (string part in rel.Split('/'))
        {
            walk = Path.Combine(walk, part);
            FileAttributes attrs;
            try { attrs = File.GetAttributes(walk); }
            catch (FileNotFoundException) { break; }
            catch (DirectoryNotFoundException) { break; }
            catch (UnauthorizedAccessException) { return "NOT_ALLOWED"; }
            catch (IOException) { break; }
            catch (Exception) { return "INVALID_PATH"; }
            if ((attrs & FileAttributes.ReparsePoint) != 0) return "SYMLINK";
        }
        full = combined;
        return null;
    }

    static string MapWorkspaceIoError(Exception ex)
    {
        if (ex is UnauthorizedAccessException) return "NOT_ALLOWED";
        if (ex is FileNotFoundException || ex is DirectoryNotFoundException) return "NOT_FOUND";
        if (ex is PathTooLongException) return "INVALID_PATH";
        int hr = ex.HResult & 0xFFFF;
        if (hr == 0x70 || hr == 0x27) return "DISK_FULL";
        if (hr == 0x20 || hr == 0x21) return "FILE_LOCKED";
        if (hr == 0x5) return "NOT_ALLOWED";
        if (hr == 0x52 || hr == 0xb7) return "EXISTS";
        return "IO";
    }

    static Dictionary<string, object> WorkspaceReply(string id, string type, string error)
    {
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["v"] = 1;
        reply["type"] = type + "-result";
        reply["id"] = id;
        reply["ok"] = error == null;
        if (error != null) reply["error"] = error;
        return reply;
    }

    static void PostWorkspaceReply(CoreWebView2 page, Dictionary<string, object> reply)
    {
        if (page == null || reply == null) return;
        try { page.PostWebMessageAsJson(json.Serialize(reply)); }
        catch (Exception ex) { Log("workspace reply failed " + ex.GetType().Name); }
    }

    static string WorkspaceMessageId(Dictionary<string, object> msg)
    {
        string rawId = msg != null && msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : null;
        if (string.IsNullOrEmpty(rawId) || rawId.Length > 128) return Guid.NewGuid().ToString("N");
        return rawId;
    }

    static string PickWorkspaceFolder()
    {
        using (FolderBrowserDialog dialog = new FolderBrowserDialog())
        {
            dialog.Description = "选择工作区文件夹";
            dialog.ShowNewFolderButton = true;
            DialogResult answer = mainForm != null && mainForm.IsHandleCreated ? dialog.ShowDialog(mainForm) : dialog.ShowDialog();
            return answer == DialogResult.OK ? dialog.SelectedPath : null;
        }
    }

    static void RememberWorkspace(string token, string root)
    {
        workspaceRoots[token] = root;
        workspaceOrder.Remove(token);
        workspaceOrder.Insert(0, token);
        while (workspaceOrder.Count > MaxWorkspaceRemembered)
        {
            // last token 不参与淘汰：从末尾找一个不是 last 的 token 丢弃。
            int dropIndex = workspaceOrder.Count - 1;
            while (dropIndex >= 0 && lastWorkspace != null && workspaceOrder[dropIndex] == lastWorkspace.Token) dropIndex -= 1;
            if (dropIndex < 0) break;
            string drop = workspaceOrder[dropIndex];
            workspaceOrder.RemoveAt(dropIndex);
            if (lastWorkspace == null || lastWorkspace.Token != drop) workspaceRoots.Remove(drop);
        }
        // last 即使不在最近 8 项里，也保留在内存表里，token 随时可用。
        if (lastWorkspace != null && !workspaceRoots.ContainsKey(lastWorkspace.Token)) workspaceRoots[lastWorkspace.Token] = lastWorkspace.Root;
    }

    static void HandleWorkspaceMessage(CoreWebView2 page, string type, Dictionary<string, object> msg)
    {
        string id = WorkspaceMessageId(msg);
        Dictionary<string, object> reply;
        try
        {
            if (type == "workspace-open")
            {
                string selected = PickWorkspaceFolder();
                if (string.IsNullOrEmpty(selected))
                {
                    reply = WorkspaceReply(id, type, "CANCELLED");
                }
                else
                {
                    string root = NormalizeWorkspaceRoot(selected);
                    if (!Directory.Exists(root))
                    {
                        reply = WorkspaceReply(id, type, "NOT_FOUND");
                    }
                    else
                    {
                        string token = RegisterOpenedWorkspace(root);
                        reply = WorkspaceReply(id, type, null);
                        reply["token"] = token;
                        reply["name"] = WorkspaceDisplayName(root);
                        reply["workspaceId"] = IdFor(root);
                        Log("workspace opened");
                    }
                }
            }
            else if (type == "workspace-restore-last")
            {
                reply = RestoreLastWorkspace(id, type);
            }
            else
            {
                string token = msg.ContainsKey("token") ? msg["token"] as string : null;
                if (!IsValidWorkspaceToken(token))
                {
                    reply = WorkspaceReply(id, type, "BAD_TOKEN");
                }
                else
                {
                    string root;
                    if (!workspaceRoots.TryGetValue(token, out root))
                    {
                        reply = WorkspaceReply(id, type, "BAD_TOKEN");
                    }
                    else
                    {
                        reply = ExecuteWorkspaceOperation(type, id, token, root, msg);
                    }
                }
            }
        }
        catch (Exception ex)
        {
            Log("workspace op failed type=" + type + " " + ex.GetType().Name);
            reply = WorkspaceReply(id, type, "IO");
        }
        PostWorkspaceReply(page, reply);
    }

    static Dictionary<string, object> ExecuteWorkspaceOperation(string type, string id, string token, string root, Dictionary<string, object> msg)
    {
        if (type == "workspace-touch")
        {
            if (!WorkspaceHasString(msg, "path")) return WorkspaceReply(id, type, "BAD_REQUEST");
            string full;
            string pathErr = ResolveWorkspacePath(root, msg["path"], out full, true);
            if (pathErr != null) return WorkspaceReply(id, type, pathErr);
            string rel = (string)msg["path"];
            RememberWorkspace(token, root);
            LastWorkspaceState touched = new LastWorkspaceState();
            touched.Root = root;
            touched.Token = token;
            touched.Path = rel;
            lastWorkspace = touched;
            SaveWorkspaces();
            return WorkspaceReply(id, type, null);
        }
        if (type == "workspace-restore")
        {
            if (!Directory.Exists(root)) return WorkspaceReply(id, type, "WORKSPACE_GONE");
            Dictionary<string, object> restored = WorkspaceReply(id, type, null);
            restored["token"] = token;
            restored["name"] = WorkspaceDisplayName(root);
            restored["workspaceId"] = IdFor(root);
            return restored;
        }
        if (type == "workspace-list") return WorkspaceList(id, type, root, msg);
        if (type == "workspace-read") return WorkspaceRead(id, type, root, msg);
        if (type == "workspace-write") return WorkspaceWrite(id, type, root, msg);
        if (type == "workspace-create") return WorkspaceCreate(id, type, root, msg);
        if (type == "workspace-recycle") return WorkspaceRecycle(id, type, root, msg);
        if (type == "workspace-delete") return WorkspaceDelete(id, type, root, msg);
        if (type == "workspace-rename") return WorkspaceRename(id, type, root, msg);
        if (type == "workspace-stat") return WorkspaceStat(id, type, root, msg);
        if (type == "workspace-same") return WorkspaceSame(id, type, root, msg);
        return WorkspaceReply(id, type, "BAD_REQUEST");
    }

    static bool WorkspaceHasString(Dictionary<string, object> msg, string key)
    {
        return msg != null && msg.ContainsKey(key) && msg[key] is string;
    }

    static Dictionary<string, object> WorkspaceList(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string full;
        string err = ResolveWorkspacePath(root, msg["path"], out full, true);
        if (err != null) return WorkspaceReply(id, type, err);
        if (!Directory.Exists(full))
        {
            if (File.Exists(full)) return WorkspaceReply(id, type, "NOT_A_DIRECTORY");
            return WorkspaceReply(id, type, "NOT_FOUND");
        }
        List<Dictionary<string, object>> entries = new List<Dictionary<string, object>>();
        try
        {
            string[] names = Directory.GetFileSystemEntries(full);
            if (names.Length > MaxWorkspaceListEntries) return WorkspaceReply(id, type, "TOO_MANY_ENTRIES");
            foreach (string entryPath in names)
            {
                FileAttributes attrs;
                try { attrs = File.GetAttributes(entryPath); }
                catch (Exception) { continue; }
                if ((attrs & FileAttributes.ReparsePoint) != 0) continue;
                string entryName;
                try { entryName = Path.GetFileName(entryPath); }
                catch (Exception) { continue; }
                if (string.IsNullOrEmpty(entryName)) continue;
                Dictionary<string, object> row = new Dictionary<string, object>();
                row["name"] = entryName;
                row["kind"] = (attrs & FileAttributes.Directory) != 0 ? "directory" : "file";
                entries.Add(row);
            }
        }
        catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        entries.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
        {
            return string.CompareOrdinal((string)a["name"], (string)b["name"]);
        });
        Dictionary<string, object> reply = WorkspaceReply(id, type, null);
        reply["entries"] = entries;
        return reply;
    }

    static Dictionary<string, object> WorkspaceRead(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path") || !WorkspaceHasString(msg, "encoding")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string encoding = (string)msg["encoding"];
        if (encoding != "text" && encoding != "base64") return WorkspaceReply(id, type, "BAD_REQUEST");
        string full;
        string err = ResolveWorkspacePath(root, msg["path"], out full, false);
        if (err != null) return WorkspaceReply(id, type, err);
        if (Directory.Exists(full)) return WorkspaceReply(id, type, "NOT_A_FILE");
        if (!File.Exists(full)) return WorkspaceReply(id, type, "NOT_FOUND");
        DateTime before;
        try
        {
            FileInfo info = new FileInfo(full);
            before = info.LastWriteTimeUtc;
            if (info.Length > MaxWorkspaceFileBytes) return WorkspaceReply(id, type, "TOO_LARGE");
        }
        catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        byte[] bytes;
        try
        {
            using (FileStream fs = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (MemoryStream ms = new MemoryStream())
            {
                byte[] buffer = new byte[81920];
                int read;
                while ((read = fs.Read(buffer, 0, buffer.Length)) > 0)
                {
                    if (ms.Length + read > MaxWorkspaceFileBytes) return WorkspaceReply(id, type, "TOO_LARGE");
                    ms.Write(buffer, 0, read);
                }
                bytes = ms.ToArray();
            }
            FileInfo after = new FileInfo(full);
            if (!after.Exists || after.LastWriteTimeUtc != before || after.Length != bytes.Length)
                return WorkspaceReply(id, type, "PATH_CHANGED");
        }
        catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        string data;
        if (encoding == "text")
        {
            data = Encoding.UTF8.GetString(bytes);
            if (data.Length > 0 && data[0] == '\uFEFF') data = data.Substring(1);
        }
        else
        {
            data = Convert.ToBase64String(bytes);
        }
        Dictionary<string, object> reply = WorkspaceReply(id, type, null);
        reply["encoding"] = encoding;
        reply["data"] = data;
        reply["size"] = bytes.Length;
        reply["mtime"] = UnixMs(before);
        return reply;
    }

    static Dictionary<string, object> WorkspaceWrite(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path") || !WorkspaceHasString(msg, "encoding") || !WorkspaceHasString(msg, "data")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string encoding = (string)msg["encoding"];
        string data = (string)msg["data"];
        if (encoding != "text" && encoding != "base64") return WorkspaceReply(id, type, "BAD_REQUEST");
        string full;
        string err = ResolveWorkspacePath(root, msg["path"], out full, false);
        if (err != null) return WorkspaceReply(id, type, err);
        byte[] payload;
        if (encoding == "text")
        {
            if (Encoding.UTF8.GetByteCount(data) > MaxWorkspaceFileBytes) return WorkspaceReply(id, type, "TOO_LARGE");
            payload = new UTF8Encoding(false).GetBytes(data);
        }
        else
        {
            if (data.Length > (MaxWorkspaceFileBytes / 3 + 1) * 4 + 4) return WorkspaceReply(id, type, "TOO_LARGE");
            try { payload = Convert.FromBase64String(data); }
            catch (FormatException) { return WorkspaceReply(id, type, "BAD_REQUEST"); }
            if (payload.Length > MaxWorkspaceFileBytes) return WorkspaceReply(id, type, "TOO_LARGE");
        }
        if (Directory.Exists(full)) return WorkspaceReply(id, type, "NOT_A_FILE");
        string parent = Path.GetDirectoryName(full);
        if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent)) return WorkspaceReply(id, type, "NOT_FOUND");
        if (File.Exists(full))
        {
            try
            {
                if ((File.GetAttributes(full) & FileAttributes.ReadOnly) != 0) return WorkspaceReply(id, type, "NOT_ALLOWED");
            }
            catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        }
        long? expectedMtime = null;
        if (msg.ContainsKey("expectedMtime"))
        {
            long value;
            if (!long.TryParse(Convert.ToString(msg["expectedMtime"]), out value))
                return WorkspaceReply(id, type, "BAD_REQUEST");
            expectedMtime = value;
        }
        try { WorkspaceAtomicWrite(full, payload, expectedMtime); }
        catch (WorkspaceChangedException) { return WorkspaceReply(id, type, "PATH_CHANGED"); }
        catch (Exception ex)
        {
            Log("workspace write failed " + ex.GetType().Name);
            return WorkspaceReply(id, type, MapWorkspaceIoError(ex));
        }
        Dictionary<string, object> reply = WorkspaceReply(id, type, null);
        reply["size"] = payload.Length;
        try { reply["mtime"] = UnixMs(File.GetLastWriteTimeUtc(full)); } catch (Exception) { reply["mtime"] = UnixMs(DateTime.UtcNow); }
        return reply;
    }

    // 同目录临时文件 + 写入落盘 + File.Replace（目标存在）或 File.Move（新建）；失败清临时文件，原文件不动。
    sealed class WorkspaceChangedException : IOException { }
    static void WorkspaceAtomicWrite(string target, byte[] payload, long? expectedMtime = null)
    {
        string dir = Path.GetDirectoryName(target);
        string temp = Path.Combine(dir, ".sidelight-tmp-" + Guid.NewGuid().ToString("N"));
        bool moved = false;
        try
        {
            using (FileStream fs = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                fs.Write(payload, 0, payload.Length);
                fs.Flush(true);
            }
            bool exists = File.Exists(target);
            if (expectedMtime.HasValue && (!exists || UnixMs(File.GetLastWriteTimeUtc(target)) != expectedMtime.Value))
                throw new WorkspaceChangedException();
            if (exists)
            {
                try
                {
                    File.Replace(temp, target, null);
                    moved = true;
                }
                catch (Exception ex)
                {
                    if (expectedMtime.HasValue && (!File.Exists(target) || UnixMs(File.GetLastWriteTimeUtc(target)) != expectedMtime.Value))
                        throw new WorkspaceChangedException();
                    Log("workspace replace failed " + ex.GetType().Name + ", trying MoveFileEx");
                    if (!MoveFileEx(temp, target, 0x1 | 0x8))
                    {
                        int code = Marshal.GetLastWin32Error();
                        throw new IOException("MoveFileEx failed " + code);
                    }
                    moved = true;
                }
            }
            else
            {
                try
                {
                    File.Move(temp, target);
                    moved = true;
                }
                catch (IOException)
                {
                    if (!File.Exists(target)) throw;
                    File.Replace(temp, target, null);
                    moved = true;
                }
            }
        }
        finally
        {
            if (!moved && File.Exists(temp))
            {
                try { File.Delete(temp); } catch (Exception) { }
            }
        }
    }

    static Dictionary<string, object> WorkspaceCreate(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path") || !WorkspaceHasString(msg, "kind")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string kind = (string)msg["kind"];
        if (kind != "file" && kind != "directory") return WorkspaceReply(id, type, "BAD_REQUEST");
        string full;
        string err = ResolveWorkspacePath(root, msg["path"], out full, false);
        if (err != null) return WorkspaceReply(id, type, err);
        if (kind == "directory")
        {
            if (File.Exists(full)) return WorkspaceReply(id, type, "NOT_A_DIRECTORY");
            if (!Directory.Exists(full))
            {
                string parent = Path.GetDirectoryName(full);
                if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent)) return WorkspaceReply(id, type, "NOT_FOUND");
                try { Directory.CreateDirectory(full); }
                catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
                if (File.Exists(full)) return WorkspaceReply(id, type, "NOT_A_DIRECTORY");
            }
            Dictionary<string, object> dirReply = WorkspaceReply(id, type, null);
            dirReply["kind"] = "directory";
            return dirReply;
        }
        bool exclusive = msg.ContainsKey("exclusive") && msg["exclusive"] is bool && (bool)msg["exclusive"];
        if (Directory.Exists(full)) return WorkspaceReply(id, type, exclusive ? "EXISTS" : "NOT_A_FILE");
        bool created = false;
        if (exclusive || !File.Exists(full))
        {
            string parent = Path.GetDirectoryName(full);
            if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent)) return WorkspaceReply(id, type, "NOT_FOUND");
            try
            {
                using (new FileStream(full, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
                created = true;
            }
            catch (IOException ex)
            {
                if (Directory.Exists(full)) return WorkspaceReply(id, type, exclusive ? "EXISTS" : "NOT_A_FILE");
                if (!File.Exists(full)) return WorkspaceReply(id, type, MapWorkspaceIoError(ex));
                if (exclusive) return WorkspaceReply(id, type, "EXISTS");
            }
            catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        }
        Dictionary<string, object> reply = WorkspaceReply(id, type, null);
        reply["kind"] = "file";
        if (exclusive) reply["created"] = created;
        return reply;
    }

    // 递归删除时对 reparse point 只删链接本身，绝不进入链接目标
    static void SafeDeleteWorkspaceDirectory(string dir)
    {
        FileAttributes attrs = File.GetAttributes(dir);
        if ((attrs & FileAttributes.ReparsePoint) != 0)
        {
            Directory.Delete(dir, false);
            return;
        }
        foreach (string entry in Directory.GetFileSystemEntries(dir))
        {
            FileAttributes child = File.GetAttributes(entry);
            if ((child & FileAttributes.ReparsePoint) != 0)
            {
                if ((child & FileAttributes.Directory) != 0) Directory.Delete(entry, false);
                else File.Delete(entry);
            }
            else if ((child & FileAttributes.Directory) != 0)
            {
                SafeDeleteWorkspaceDirectory(entry);
            }
            else
            {
                File.Delete(entry);
            }
        }
        Directory.Delete(dir, false);
    }

    // 用户删除文档只走系统回收站。workspace-delete 留给缓存清理等底层操作。
    static Dictionary<string, object> WorkspaceRecycle(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string path;
        string error = ResolveWorkspacePath(root, msg["path"], out path, false);
        if (error != null) return WorkspaceReply(id, type, error);
        if (Directory.Exists(path)) return WorkspaceReply(id, type, "NOT_A_FILE");
        if (!File.Exists(path)) return WorkspaceReply(id, type, "NOT_FOUND");
        string extension = Path.GetExtension(path).ToLowerInvariant();
        if (extension != ".md" && extension != ".markdown") return WorkspaceReply(id, type, "NOT_ALLOWED");
        try
        {
            if (new DriveInfo(Path.GetPathRoot(path)).DriveType == DriveType.Fixed && RecycleOnly.Move(path))
                return WorkspaceReply(id, type, null);
        }
        catch (Exception ex) { Log("recycle refused " + ex.GetType().Name); }
        return WorkspaceReply(id, type, "RECYCLE_UNAVAILABLE");
    }

    static Dictionary<string, object> WorkspaceDelete(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string full;
        string err = ResolveWorkspacePath(root, msg["path"], out full, false);
        if (err != null) return WorkspaceReply(id, type, err);
        bool recursive = msg.ContainsKey("recursive") && msg["recursive"] is bool && (bool)msg["recursive"];
        try
        {
            if (Directory.Exists(full))
            {
                if (recursive)
                {
                    SafeDeleteWorkspaceDirectory(full);
                }
                else
                {
                    if (Directory.GetFileSystemEntries(full).Length > 0) return WorkspaceReply(id, type, "DIRECTORY_NOT_EMPTY");
                    Directory.Delete(full, false);
                }
            }
            else if (File.Exists(full))
            {
                File.Delete(full);
            }
            else
            {
                return WorkspaceReply(id, type, "NOT_FOUND");
            }
        }
        catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        return WorkspaceReply(id, type, null);
    }

    static Dictionary<string, object> WorkspaceRename(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "from") || !WorkspaceHasString(msg, "to")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string src;
        string dst;
        string err = ResolveWorkspacePath(root, msg["from"], out src, false);
        if (err != null) return WorkspaceReply(id, type, err);
        err = ResolveWorkspacePath(root, msg["to"], out dst, false);
        if (err != null) return WorkspaceReply(id, type, err);
        bool srcDir = Directory.Exists(src);
        bool srcFile = File.Exists(src);
        if (!srcDir && !srcFile) return WorkspaceReply(id, type, "NOT_FOUND");
        if (srcDir)
        {
            string srcPrefix = src.EndsWith(Path.DirectorySeparatorChar.ToString()) ? src : src + Path.DirectorySeparatorChar;
            if (dst.StartsWith(srcPrefix, StringComparison.OrdinalIgnoreCase)) return WorkspaceReply(id, type, "INVALID_PATH");
        }
        if (string.Equals(src, dst, StringComparison.OrdinalIgnoreCase))
        {
            if (string.Equals(src, dst, StringComparison.Ordinal)) return WorkspaceReply(id, type, null);
            string temp = Path.Combine(Path.GetDirectoryName(src), ".sidelight-case-" + Guid.NewGuid().ToString("N"));
            try
            {
                if (srcDir)
                {
                    Directory.Move(src, temp);
                    try { Directory.Move(temp, dst); }
                    catch (Exception) { try { Directory.Move(temp, src); } catch (Exception) { } throw; }
                }
                else
                {
                    File.Move(src, temp);
                    try { File.Move(temp, dst); }
                    catch (Exception) { try { File.Move(temp, src); } catch (Exception) { } throw; }
                }
            }
            catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
            return WorkspaceReply(id, type, null);
        }
        string parent = Path.GetDirectoryName(dst);
        if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent)) return WorkspaceReply(id, type, "NOT_FOUND");
        if (File.Exists(dst) || Directory.Exists(dst)) return WorkspaceReply(id, type, "EXISTS");
        try
        {
            if (srcDir) Directory.Move(src, dst);
            else File.Move(src, dst);
        }
        catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        return WorkspaceReply(id, type, null);
    }

    static Dictionary<string, object> WorkspaceStat(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "path")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string full;
        string err = ResolveWorkspacePath(root, msg["path"], out full, true);
        if (err != null) return WorkspaceReply(id, type, err);
        if (Directory.Exists(full))
        {
            Dictionary<string, object> dirReply = WorkspaceReply(id, type, null);
            dirReply["kind"] = "directory";
            dirReply["size"] = 0;
            dirReply["mtime"] = 0;
            return dirReply;
        }
        if (File.Exists(full))
        {
            try
            {
                FileInfo info = new FileInfo(full);
                Dictionary<string, object> fileReply = WorkspaceReply(id, type, null);
                fileReply["kind"] = "file";
                fileReply["size"] = info.Length;
                fileReply["mtime"] = UnixMs(info.LastWriteTimeUtc);
                return fileReply;
            }
            catch (Exception ex) { return WorkspaceReply(id, type, MapWorkspaceIoError(ex)); }
        }
        return WorkspaceReply(id, type, "NOT_FOUND");
    }

    static Dictionary<string, object> WorkspaceSame(string id, string type, string root, Dictionary<string, object> msg)
    {
        if (!WorkspaceHasString(msg, "a") || !WorkspaceHasString(msg, "b")) return WorkspaceReply(id, type, "BAD_REQUEST");
        string a;
        string b;
        string err = ResolveWorkspacePath(root, msg["a"], out a, true);
        if (err != null) return WorkspaceReply(id, type, err);
        err = ResolveWorkspacePath(root, msg["b"], out b, true);
        if (err != null) return WorkspaceReply(id, type, err);
        Dictionary<string, object> reply = WorkspaceReply(id, type, null);
        reply["same"] = string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        return reply;
    }

    static Dictionary<string, object> WsFields(params object[] pairs)
    {
        Dictionary<string, object> map = new Dictionary<string, object>();
        for (int i = 0; i + 1 < pairs.Length; i += 2) map[(string)pairs[i]] = pairs[i + 1];
        return map;
    }

    // 无 WebView 自测：对空临时目录直接跑 token 操作（不经过选择器，不写 stateDir/workspaces.json）。
    // 用法：Sidelight.exe --workspace-selftest <空临时目录> <结果 JSON 路径>；全过退出 0，否则 1。
    static void RunWorkspaceSelfTest(string[] args)
    {
        string root = args[1];
        string outPath = args[2];
        List<Dictionary<string, object>> checks = new List<Dictionary<string, object>>();
        bool allOk = true;
        List<string> tempCleanup = new List<string>();
        try
        {
            string rootFull = NormalizeWorkspaceRoot(root);
            if (Directory.Exists(rootFull) && Directory.GetFileSystemEntries(rootFull).Length > 0)
            {
                throw new InvalidOperationException("selftest root must be an empty temp directory");
            }
            Directory.CreateDirectory(rootFull);
            string token = NewWorkspaceToken();
            RegisterWorkspaceForTest(token, rootFull);
            Func<string, Dictionary<string, object>, Dictionary<string, object>> op = delegate(string type, Dictionary<string, object> fields)
            {
                return ExecuteWorkspaceOperation(type, "selftest", token, rootFull, fields);
            };
            Func<Dictionary<string, object>, bool> okOf = delegate(Dictionary<string, object> reply)
            {
                return reply.ContainsKey("ok") && reply["ok"] is bool && (bool)reply["ok"];
            };
            Func<Dictionary<string, object>, string> errorOf = delegate(Dictionary<string, object> reply)
            {
                return reply.ContainsKey("error") ? Convert.ToString(reply["error"]) : null;
            };
            Func<string, bool, string, bool> check = delegate(string name, bool ok, string detail)
            {
                Dictionary<string, object> row = new Dictionary<string, object>();
                row["name"] = name;
                row["ok"] = ok;
                if (!string.IsNullOrEmpty(detail)) row["detail"] = detail;
                checks.Add(row);
                if (!ok) allOk = false;
                return ok;
            };
            Func<Dictionary<string, object>, string, bool> expectError = delegate(Dictionary<string, object> reply, string code)
            {
                return !okOf(reply) && errorOf(reply) == code;
            };

            Dictionary<string, object> r = op("workspace-list", WsFields("path", ""));
            check("list 空根目录", okOf(r) && r.ContainsKey("entries") && ((System.Collections.ICollection)r["entries"]).Count == 0, errorOf(r));
            check("display name 取目录显示名", WorkspaceDisplayName(rootFull) == Path.GetFileName(rootFull.TrimEnd('\\', '/')), WorkspaceDisplayName(rootFull));

            check("create 中文/空格目录", okOf(op("workspace-create", WsFields("path", "中文 目录", "kind", "directory"))), "");
            check("create 中文/空格文件", okOf(op("workspace-create", WsFields("path", "中文 目录/笔记 一.md", "kind", "file"))), "");
            string text = "# 标题\n第一行\n";
            r = op("workspace-write", WsFields("path", "中文 目录/笔记 一.md", "encoding", "text", "data", text));
            check("write 文本", okOf(r) && Convert.ToInt32(r["size"]) == Encoding.UTF8.GetByteCount(text), errorOf(r));
            check("排他新建拒绝已存在文件", expectError(op("workspace-create", WsFields("path", "中文 目录/笔记 一.md", "kind", "file", "exclusive", true)), "EXISTS"), "");
            check("缓存仍可幂等打开", okOf(op("workspace-create", WsFields("path", "中文 目录/笔记 一.md", "kind", "file"))), "");
            long firstTime = Long(r, "mtime");
            check("工作区写入拒绝过期版本", expectError(op("workspace-write", WsFields("path", "中文 目录/笔记 一.md",
                "encoding", "text", "data", "错误版本", "expectedMtime", firstTime - 1)), "PATH_CHANGED"), "");
            check("工作区写入拒绝重建外部已删文档", expectError(op("workspace-write", WsFields("path", "已删除.md",
                "encoding", "text", "data", "错误版本", "expectedMtime", firstTime)), "PATH_CHANGED") &&
                !File.Exists(Path.Combine(rootFull, "已删除.md")), "");
            check("工作区写入接受核对过的版本", okOf(op("workspace-write", WsFields("path", "中文 目录/笔记 一.md",
                "encoding", "text", "data", text, "expectedMtime", firstTime))), "");
            check("系统回收拒绝目录和越界路径", expectError(op("workspace-recycle", WsFields("path", "中文 目录")), "NOT_A_FILE") &&
                expectError(op("workspace-recycle", WsFields("path", "../测试.md")), "INVALID_PATH"), "");
            RecycleOnly sink = new RecycleOnly();
            check("Shell 永久删除前中止，允许回收", sink.PreDeleteItem(0, IntPtr.Zero) < 0 &&
                sink.PreDeleteItem(0x80, IntPtr.Zero) == 0, "");
            Dictionary<string, object> readB64 = op("workspace-read", WsFields("path", "中文 目录/笔记 一.md", "encoding", "base64"));
            byte[] decoded = okOf(readB64) ? Convert.FromBase64String((string)readB64["data"]) : new byte[0];
            check("read base64 与写入字节一致", okOf(readB64) && Convert.ToBase64String(decoded) == Convert.ToBase64String(Encoding.UTF8.GetBytes(text)), errorOf(readB64));
            Dictionary<string, object> readText = op("workspace-read", WsFields("path", "中文 目录/笔记 一.md", "encoding", "text"));
            check("read text 往返一致", okOf(readText) && (string)readText["data"] == text, errorOf(readText));

            byte[] binary = new byte[] { 0, 1, 2, 255, 254, 10, 13 };
            string binaryB64 = Convert.ToBase64String(binary);
            check("write base64 二进制", okOf(op("workspace-write", WsFields("path", "中文 目录/数据 文件.bin", "encoding", "base64", "data", binaryB64))), "");
            Dictionary<string, object> readBinary = op("workspace-read", WsFields("path", "中文 目录/数据 文件.bin", "encoding", "base64"));
            check("read base64 二进制逐字节一致", okOf(readBinary) && (string)readBinary["data"] == binaryB64, errorOf(readBinary));

            Dictionary<string, object> listed = op("workspace-list", WsFields("path", "中文 目录"));
            bool hasNote = false;
            bool hasBin = false;
            if (okOf(listed) && listed.ContainsKey("entries"))
            {
                foreach (Dictionary<string, object> row in (List<Dictionary<string, object>>)listed["entries"])
                {
                    if ((string)row["name"] == "笔记 一.md" && (string)row["kind"] == "file") hasNote = true;
                    if ((string)row["name"] == "数据 文件.bin" && (string)row["kind"] == "file") hasBin = true;
                }
            }
            check("list 中文目录含中文/空格文件", hasNote && hasBin, errorOf(listed));

            check("rename 中文/空格文件", okOf(op("workspace-rename", WsFields("from", "中文 目录/笔记 一.md", "to", "中文 目录/笔记 二.md"))), "");
            check("rename 后旧名 NOT_FOUND", expectError(op("workspace-stat", WsFields("path", "中文 目录/笔记 一.md")), "NOT_FOUND"), "");
            check("rename 后新名可读", okOf(op("workspace-read", WsFields("path", "中文 目录/笔记 二.md", "encoding", "text"))), "");

            Dictionary<string, object> same = op("workspace-same", WsFields("a", "中文 目录/笔记 二.md", "b", "中文 目录/笔记 二.md"));
            check("same 同路径为 true", okOf(same) && same["same"] is bool && (bool)same["same"], errorOf(same));
            Dictionary<string, object> notSame = op("workspace-same", WsFields("a", "中文 目录/笔记 二.md", "b", "中文 目录/数据 文件.bin"));
            check("same 不同文件为 false", okOf(notSame) && notSame["same"] is bool && !(bool)notSame["same"], errorOf(notSame));
            check("create case.md", okOf(op("workspace-create", WsFields("path", "case.md", "kind", "file"))), "");
            Dictionary<string, object> sameCase = op("workspace-same", WsFields("a", "case.md", "b", "CASE.md"));
            check("same 大小写别名（Windows）", okOf(sameCase) && sameCase["same"] is bool && (bool)sameCase["same"], errorOf(sameCase));

            check("create 递归删除夹具目录", okOf(op("workspace-create", WsFields("path", "锁定 目录", "kind", "directory"))) && okOf(op("workspace-create", WsFields("path", "锁定 目录/子", "kind", "directory"))) && okOf(op("workspace-create", WsFields("path", "锁定 目录/子/文件.md", "kind", "file"))), "");
            check("delete 非空目录且不递归 → DIRECTORY_NOT_EMPTY", expectError(op("workspace-delete", WsFields("path", "锁定 目录", "recursive", false)), "DIRECTORY_NOT_EMPTY"), "");
            check("delete 非空目录递归成功", okOf(op("workspace-delete", WsFields("path", "锁定 目录", "recursive", true))), "");
            check("delete 递归后 NOT_FOUND", expectError(op("workspace-stat", WsFields("path", "锁定 目录")), "NOT_FOUND"), "");
            check("create 夹具二", okOf(op("workspace-create", WsFields("path", "可删.md", "kind", "file"))) && okOf(op("workspace-delete", WsFields("path", "可删.md"))), "");
            check("delete 不存在 → NOT_FOUND", expectError(op("workspace-delete", WsFields("path", "可删.md")), "NOT_FOUND"), "");

            string absolutePath = Path.Combine(rootFull, "逃逸.md");
            check("越界 ../ 拒绝", expectError(op("workspace-write", WsFields("path", "../escape.md", "encoding", "text", "data", "x")), "INVALID_PATH"), "");
            check("越界 a/../../ 拒绝", expectError(op("workspace-read", WsFields("path", "中文 目录/../../escape.md", "encoding", "text")), "INVALID_PATH"), "");
            check("绝对路径拒绝", expectError(op("workspace-read", WsFields("path", absolutePath, "encoding", "text")), "INVALID_PATH"), "");
            check("以 / 开头拒绝", expectError(op("workspace-read", WsFields("path", "/etc/passwd", "encoding", "text")), "INVALID_PATH"), "");
            check("反斜杠拒绝", expectError(op("workspace-write", WsFields("path", "a\\b.md", "encoding", "text", "data", "x")), "INVALID_PATH"), "");
            check("盘符/冒号拒绝", expectError(op("workspace-write", WsFields("path", "C:/evil.md", "encoding", "text", "data", "x")), "INVALID_PATH"), "");
            check("保留设备名拒绝", expectError(op("workspace-write", WsFields("path", "CON", "encoding", "text", "data", "x")), "INVALID_PATH"), "");
            check("尾部点拒绝", expectError(op("workspace-write", WsFields("path", "bad.", "encoding", "text", "data", "x")), "INVALID_PATH"), "");
            check("空路径写拒绝", expectError(op("workspace-write", WsFields("path", "", "encoding", "text", "data", "x")), "INVALID_PATH"), "");
            check("类型不符：目录位置建目录 → NOT_A_DIRECTORY", expectError(op("workspace-create", WsFields("path", "中文 目录/笔记 二.md", "kind", "directory")), "NOT_A_DIRECTORY"), "");
            check("类型不符：文件位置读目录 → NOT_A_FILE", expectError(op("workspace-read", WsFields("path", "中文 目录", "encoding", "text")), "NOT_A_FILE"), "");
            check("create 覆盖目标夹具", okOf(op("workspace-create", WsFields("path", "别处.md", "kind", "file"))), "");
            check("rename 目标已存在 → EXISTS 且不覆盖", expectError(op("workspace-rename", WsFields("from", "别处.md", "to", "中文 目录/笔记 二.md")), "EXISTS") && okOf(op("workspace-stat", WsFields("path", "别处.md"))), "");
            check("rename 越界拒绝", expectError(op("workspace-rename", WsFields("from", "别处.md", "to", "../别处.md")), "INVALID_PATH"), "");
            check("rename 目录进自身拒绝", expectError(op("workspace-rename", WsFields("from", "中文 目录", "to", "中文 目录/子")), "INVALID_PATH"), "");
            check("token 为 64 位十六进制", IsValidWorkspaceToken(NewWorkspaceToken()) && IsValidWorkspaceToken(token) && !IsValidWorkspaceToken("bad") && !IsValidWorkspaceToken(null), "");

            // 目录联接（junction）逃逸：宿主必须返回 SYMLINK，且外部文件保持原样
            string outside = Path.Combine(Path.GetDirectoryName(rootFull), "sidelight-ws-outside-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(outside);
            tempCleanup.Add(outside);
            File.WriteAllText(Path.Combine(outside, "secret.txt"), "outside-secret", new UTF8Encoding(false));
            string linkPath = Path.Combine(rootFull, "链接 点");
            bool linked = false;
            try
            {
                ProcessStartInfo mklink = new ProcessStartInfo("cmd.exe", "/c mklink /J \"" + linkPath + "\" \"" + outside + "\"");
                mklink.UseShellExecute = false;
                mklink.CreateNoWindow = true;
                using (Process proc = Process.Start(mklink))
                {
                    if (proc != null) { proc.WaitForExit(5000); linked = proc.ExitCode == 0 && Directory.Exists(linkPath); }
                }
            }
            catch (Exception) { linked = false; }
            if (check("junction 创建夹具", linked, ""))
            {
                check("junction list → SYMLINK", expectError(op("workspace-list", WsFields("path", "链接 点")), "SYMLINK"), "");
                check("junction 内读文件 → SYMLINK", expectError(op("workspace-read", WsFields("path", "链接 点/secret.txt", "encoding", "text")), "SYMLINK"), "");
                check("junction 内写文件 → SYMLINK", expectError(op("workspace-write", WsFields("path", "链接 点/new.txt", "encoding", "text", "data", "x")), "SYMLINK"), "");
                check("junction 递归删除 → SYMLINK", expectError(op("workspace-delete", WsFields("path", "链接 点", "recursive", true)), "SYMLINK"), "");
                check("junction 外部文件未被改动", File.Exists(Path.Combine(outside, "secret.txt")) && !File.Exists(Path.Combine(outside, "new.txt")), "");
                try { Directory.Delete(linkPath, false); } catch (Exception) { }
            }

            // ---------- 上次工作区（last）持久化自测：独立临时 state 目录，不碰用户真实状态 ----------
            // 放在调用方给的 selftest 临时目录旁边（与 junction 夹具同一父目录），不往系统 TEMP 写。
            string stateTestDir = Path.Combine(Path.GetDirectoryName(rootFull), "sidelight-ws-state-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(stateTestDir);
            tempCleanup.Add(stateTestDir);
            string previousWorkspacesPath = workspacesPath;
            workspacesPath = Path.Combine(stateTestDir, "workspaces.json");
            try
            {
                Func<string, string, Dictionary<string, object>, Dictionary<string, object>> runTokenOp = delegate(string opType, string opToken, Dictionary<string, object> fields)
                {
                    string opRoot;
                    if (opToken == null || !workspaceRoots.TryGetValue(opToken, out opRoot)) return WorkspaceReply("selftest", opType, "BAD_TOKEN");
                    return ExecuteWorkspaceOperation(opType, "selftest", opToken, opRoot, fields);
                };
                Func<string, bool> isGoneReply = delegate(string detail)
                {
                    return detail == "WORKSPACE_GONE";
                };

                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                Dictionary<string, object> lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("last 空：无记录 → NO_LAST_WORKSPACE", expectError(lastReply, "NO_LAST_WORKSPACE"), errorOf(lastReply));

                // 模拟 workspace-open 成功：新 token + last={root, token, path:""} 并落盘
                string openRoot = Path.Combine(stateTestDir, "打开 工作区");
                Directory.CreateDirectory(openRoot);
                string openRootFull = NormalizeWorkspaceRoot(openRoot);
                string openToken = RegisterOpenedWorkspace(openRootFull);
                string savedState = File.Exists(workspacesPath) ? File.ReadAllText(workspacesPath, Encoding.UTF8) : "";
                check("open 设置 last（root/token/path 空）并写 workspaces.json", lastWorkspace != null && lastWorkspace.Token == openToken && lastWorkspace.Root == openRootFull && lastWorkspace.Path == "" && savedState.Contains("\"last\""), savedState.Length.ToString());
                check("open 后 token 在内存表且 workspace-restore 可用", workspaceRoots.ContainsKey(openToken) && okOf(ExecuteWorkspaceOperation("workspace-restore", "selftest", openToken, workspaceRoots[openToken], WsFields())), "");
                lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("open 后立即 restore-last 返回 token/name/path", okOf(lastReply) && Convert.ToString(lastReply["token"]) == openToken && Convert.ToString(lastReply["path"]) == "" && Convert.ToString(lastReply["name"]) == WorkspaceDisplayName(openRootFull), errorOf(lastReply));

                // 重启模拟：清空内存，只从 workspaces.json 重新 LoadWorkspaces
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("重启（重新 LoadWorkspaces）后 last 可恢复且 path 仍为空", okOf(lastReply) && Convert.ToString(lastReply["token"]) == openToken && Convert.ToString(lastReply["path"]) == "" && Convert.ToString(lastReply["name"]) == WorkspaceDisplayName(openRootFull), errorOf(lastReply));
                check("重启后 last token 已补回内存表并可 list", okOf(runTokenOp("workspace-list", openToken, WsFields("path", ""))), "");

                // workspace-touch：更新 last.path 并持久化
                Dictionary<string, object> touchReply = runTokenOp("workspace-touch", openToken, WsFields("token", openToken, "path", "中文 目录/笔记.md"));
                check("touch 合法相对路径成功并更新 last.path", okOf(touchReply) && lastWorkspace != null && lastWorkspace.Path == "中文 目录/笔记.md" && lastWorkspace.Token == openToken, errorOf(touchReply));
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("touch path 重启后仍返回", okOf(lastReply) && Convert.ToString(lastReply["token"]) == openToken && Convert.ToString(lastReply["path"]) == "中文 目录/笔记.md", errorOf(lastReply));

                // 非法 path 全部拒绝，且 last 不被改动
                string[] badTouchPaths = new string[] { "../escape.md", "a/../../escape.md", "C:/evil.md", "/abs.md", "a\\b.md", "a//b.md", "CON", "bad.", "a/", "a/./b.md" };
                bool touchRejected = true;
                foreach (string badTouch in badTouchPaths)
                {
                    if (!expectError(runTokenOp("workspace-touch", openToken, WsFields("token", openToken, "path", badTouch)), "INVALID_PATH")) touchRejected = false;
                }
                check("touch 非法 path 全部 INVALID_PATH 且 last 不变", touchRejected && lastWorkspace != null && lastWorkspace.Path == "中文 目录/笔记.md" && lastWorkspace.Token == openToken, lastWorkspace == null ? "last=null" : lastWorkspace.Path);
                check("touch 缺 path → BAD_REQUEST", expectError(runTokenOp("workspace-touch", openToken, WsFields("token", openToken)), "BAD_REQUEST") && lastWorkspace != null && lastWorkspace.Path == "中文 目录/笔记.md", "");
                string badToken = new string('b', 64);
                check("touch 未知 token → BAD_TOKEN 且不进 last", expectError(runTokenOp("workspace-touch", badToken, WsFields("token", badToken, "path", "x.md")), "BAD_TOKEN") && lastWorkspace != null && lastWorkspace.Token == openToken && lastWorkspace.Path == "中文 目录/笔记.md", "");
                check("touch 非字符串 path → BAD_REQUEST", expectError(runTokenOp("workspace-touch", openToken, WsFields("token", openToken, "path", 12)), "BAD_REQUEST") && lastWorkspace != null && lastWorkspace.Path == "中文 目录/笔记.md", "");
                Dictionary<string, object> missingStat = runTokenOp("workspace-stat", openToken, WsFields("path", "不存在.md"));
                check("失败的 workspace 操作（NOT_FOUND）不清 last", expectError(missingStat, "NOT_FOUND") && lastWorkspace != null && lastWorkspace.Path == "中文 目录/笔记.md", errorOf(missingStat));
                touchReply = runTokenOp("workspace-touch", openToken, WsFields("token", openToken, "path", ""));
                check("touch 空 path 允许（打开文件夹场景）", okOf(touchReply) && lastWorkspace != null && lastWorkspace.Path == "", errorOf(touchReply));
                check("touch 恢复笔记路径供后续断言", okOf(runTokenOp("workspace-touch", openToken, WsFields("token", openToken, "path", "中文 目录/笔记.md"))), "");

                // 连续打开 10 个新工作区：每个 open 都成为新的 last；最近 8 个 token 之外淘汰，但最后一个 last 绝不丢
                List<string> manyTokens = new List<string>();
                for (int openIndex = 0; openIndex < 10; openIndex += 1)
                {
                    string manyRoot = Path.Combine(stateTestDir, "批量 " + openIndex);
                    Directory.CreateDirectory(manyRoot);
                    manyTokens.Add(RegisterOpenedWorkspace(NormalizeWorkspaceRoot(manyRoot)));
                }
                string newestToken = manyTokens[manyTokens.Count - 1];
                check("连续 open 10 个工作区后 last 是最后一个且未丢", lastWorkspace != null && lastWorkspace.Token == newestToken && workspaceRoots.ContainsKey(newestToken) && workspaceOrder.Count == MaxWorkspaceRemembered, "");
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("10 个 token 后重启 last 仍可恢复", okOf(lastReply) && Convert.ToString(lastReply["token"]) == newestToken, errorOf(lastReply));

                // 钉住 last：把 last.path 改到当前 last（newestToken），再用 RememberWorkspace 加入 9 个更新的 token（不改 last）；last 不得被 8 项上限淘汰
                check("touch 当前 last 工作区写入 path", okOf(runTokenOp("workspace-touch", newestToken, WsFields("token", newestToken, "path", "钉住.md"))) && lastWorkspace != null && lastWorkspace.Token == newestToken && lastWorkspace.Path == "钉住.md", "");
                List<string> pinTokens = new List<string>();
                for (int pinIndex = 0; pinIndex < 9; pinIndex += 1)
                {
                    string pinRoot = Path.Combine(stateTestDir, "钉住 之后 " + pinIndex);
                    Directory.CreateDirectory(pinRoot);
                    string pinToken = NewWorkspaceToken();
                    RememberWorkspace(pinToken, NormalizeWorkspaceRoot(pinRoot));
                    pinTokens.Add(pinToken);
                }
                SaveWorkspaces();
                bool oldEvicted = false;
                foreach (string manyToken in manyTokens)
                {
                    if (manyToken != newestToken && !workspaceRoots.ContainsKey(manyToken)) oldEvicted = true;
                }
                check("8+ token 淘汰后 last token 仍在内存表（last 未被清理）", workspaceRoots.ContainsKey(newestToken) && lastWorkspace != null && lastWorkspace.Token == newestToken && lastWorkspace.Path == "钉住.md", "");
                check("普通 token 仍按 8 项上限淘汰", oldEvicted && workspaceOrder.Count == MaxWorkspaceRemembered && !workspaceRoots.ContainsKey(manyTokens[0]), workspaceOrder.Count.ToString());
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("淘汰后重启仍能恢复被钉住的 last token/path", okOf(lastReply) && Convert.ToString(lastReply["token"]) == newestToken && Convert.ToString(lastReply["path"]) == "钉住.md", errorOf(lastReply));
                Dictionary<string, object> oldRestore = runTokenOp("workspace-restore", pinTokens[pinTokens.Count - 1], WsFields());
                check("旧 workspace-restore 消息对仍在表里的 token 仍工作", okOf(oldRestore) && Convert.ToString(oldRestore["token"]) == pinTokens[pinTokens.Count - 1], errorOf(oldRestore));
                check("已淘汰的普通 token 按原行为返回 BAD_TOKEN", expectError(runTokenOp("workspace-restore", manyTokens[0], WsFields()), "BAD_TOKEN"), "");

                // 目录被删除：restore-last → WORKSPACE_GONE，并清失效 last（持久化）
                string goneRoot = Path.Combine(stateTestDir, "将被删除");
                Directory.CreateDirectory(goneRoot);
                string goneRootFull = NormalizeWorkspaceRoot(goneRoot);
                string goneToken = RegisterOpenedWorkspace(goneRootFull);
                check("目录删除前 last 指向该工作区", lastWorkspace != null && lastWorkspace.Token == goneToken && Directory.Exists(goneRoot), "");
                Directory.Delete(goneRoot, true);
                Dictionary<string, object> goneReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("目录不存在 → WORKSPACE_GONE 且清 last", expectError(goneReply, "WORKSPACE_GONE") && isGoneReply(errorOf(goneReply)) && lastWorkspace == null, errorOf(goneReply));
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                check("WORKSPACE_GONE 已落盘：重启后 NO_LAST_WORKSPACE", expectError(RestoreLastWorkspace("selftest", "workspace-restore-last"), "NO_LAST_WORKSPACE") && lastWorkspace == null, "");
                check("workspace-restore 旧语义不变：目录不在仍回 WORKSPACE_GONE", expectError(ExecuteWorkspaceOperation("workspace-restore", "selftest", goneToken, goneRootFull, WsFields()), "WORKSPACE_GONE"), "");

                // workspaces.json 损坏容错
                File.WriteAllText(workspacesPath, "{坏掉的 json", new UTF8Encoding(false));
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                bool corruptLoaded = true;
                try { LoadWorkspaces(); } catch (Exception) { corruptLoaded = false; }
                check("workspaces.json 损坏：LoadWorkspaces 不抛、表清空、restore-last → NO_LAST_WORKSPACE", corruptLoaded && lastWorkspace == null && workspaceRoots.Count == 0 && expectError(RestoreLastWorkspace("selftest", "workspace-restore-last"), "NO_LAST_WORKSPACE"), "");
                string recoverRoot = Path.Combine(stateTestDir, "损坏 后恢复");
                Directory.CreateDirectory(recoverRoot);
                string recoverRootFull = NormalizeWorkspaceRoot(recoverRoot);
                string recoverToken = RegisterOpenedWorkspace(recoverRootFull);
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                lastReply = RestoreLastWorkspace("selftest", "workspace-restore-last");
                check("损坏后重新 open 写回有效 JSON 并可重启恢复", okOf(lastReply) && Convert.ToString(lastReply["token"]) == recoverToken, errorOf(lastReply));

                // 旧格式（只有 items、没有 last）：旧 token 仍可用，last 为空
                string legacyState = "{\"v\":1,\"items\":[{\"token\":\"" + recoverToken + "\",\"path\":" + json.Serialize(recoverRootFull) + "}]}";
                File.WriteAllText(workspacesPath, legacyState, new UTF8Encoding(false));
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
                LoadWorkspaces();
                Dictionary<string, object> legacyRestore = runTokenOp("workspace-restore", recoverToken, WsFields());
                check("旧格式 workspaces.json 兼容：旧 token 可 restore，last 为空", okOf(legacyRestore) && workspaceRoots.ContainsKey(recoverToken) && lastWorkspace == null && expectError(RestoreLastWorkspace("selftest", "workspace-restore-last"), "NO_LAST_WORKSPACE"), errorOf(legacyRestore));
            }
            finally
            {
                workspacesPath = previousWorkspacesPath;
                workspaceRoots.Clear();
                workspaceOrder.Clear();
                lastWorkspace = null;
            }
            Dictionary<string, object> created = op("workspace-create", WsFields("path", "排他新建.md", "kind", "file", "exclusive", true));
            check("排他新建回传已创建，重试拒绝同名空文件", okOf(created) && Convert.ToBoolean(created["created"]) &&
                expectError(op("workspace-create", WsFields("path", "排他新建.md", "kind", "file", "exclusive", true)), "EXISTS"), "");
            CheckDocumentLifecycle(rootFull, token, check);
            // 根下最终不应有临时文件残留
            string[] leftovers = Directory.GetFiles(rootFull, ".sidelight-tmp-*", SearchOption.AllDirectories);
            check("无原子写临时文件残留", leftovers.Length == 0, string.Join(",", leftovers));
        }
        catch (Exception ex)
        {
            allOk = false;
            Dictionary<string, object> row = new Dictionary<string, object>();
            row["name"] = "selftest exception";
            row["ok"] = false;
            row["detail"] = ex.GetType().Name + ": " + ex.Message;
            checks.Add(row);
        }
        finally
        {
            foreach (string dir in tempCleanup) { try { Directory.Delete(dir, true); } catch (Exception) { } }
            Dictionary<string, object> report = new Dictionary<string, object>();
            report["ok"] = allOk;
            report["checks"] = checks;
            try { File.WriteAllText(outPath, json.Serialize(report), new UTF8Encoding(false)); } catch (Exception) { Environment.Exit(1); }
        }
        Environment.Exit(allOk ? 0 : 1);
    }

    // 与现有 --workspace-selftest 共用隔离空目录；不触发系统回收，不打开窗口。
    static void CheckDocumentLifecycle(string root, string token, Func<string, bool, string, bool> check)
    {
        string dir = Path.Combine(root, "生命周期");
        Directory.CreateDirectory(dir);
        string source = Path.Combine(dir, "周记.md");
        File.WriteAllText(source, "初稿");
        SetCurrentDoc(source);
        lastWorkspace = new LastWorkspaceState { Root = root, Token = token, Path = "" };
        Dictionary<string, object> doc = DocumentPayload(currentMeta);
        string id = Str(doc, "docId");
        check("单文件精确匹配工作区，不泄漏绝对路径", id.Length == 16 && Str(doc, "workspaceToken") == token &&
            Str(doc, "workspacePath") == "生命周期/周记.md" && !json.Serialize(doc).Contains(root.Replace("\\", "\\\\")), "");
        lastWorkspace = new LastWorkspaceState { Root = Path.Combine(root, "别处"), Token = token, Path = "" };
        check("工作区外的同名文档不可绑定", !DocumentPayload(currentMeta).ContainsKey("workspacePath"), "");
        lastWorkspace = null;
        check("三端缓存键向量一致", CacheKey("周记.md") == "周记~fea43d6127e26868" &&
            CacheKey("甲📝.md") == "甲~182fcaa26da94c1c" &&
            CacheKey("屏幕 截图（2）.markdown") == "屏幕-截图-2~4cd39f347610d9d9", "");
        string draft = DraftPath();
        string draftDir = Path.GetDirectoryName(draft);
        Directory.CreateDirectory(draftDir);
        string old = Path.Combine(draftDir, "周记.md");
        File.WriteAllText(old, "上次的草稿");
        check("唯一候选能回读旧草稿", ReadableCachePath(draft) == old, "");
        string first = Path.Combine(dir, "旧稿.md");
        File.WriteAllText(first, "另篇");
        SetCurrentDoc(first);
        string previous = Path.Combine(draftDir, "旧稿.md");
        File.WriteAllText(previous, "旧草稿");
        check("主动丢弃后不再提示，保留旧件", ClearDraft() == null && ReadableCachePath(DraftPath()) == null &&
            File.Exists(previous), "");
        SetCurrentDoc(source);
        File.WriteAllText(Path.Combine(dir, "周记.markdown"), "同名的另一篇");
        check("扩展名有歧义则跳过，旧草稿保留", ReadableCachePath(draft) == null && File.Exists(old), "");
        long size, mtime;
        check("新草稿独立保存", WriteDraft("原文档草稿", out size, out mtime) == null &&
            ReadableCachePath(draft) == draft && File.ReadAllText(old) == "上次的草稿", "");
        check("按 UTF-8 字节拒绝重开时读不回的超限中文草稿", WriteDraft(new string('稿', 2097153), out size, out mtime) == "TOO_LARGE" &&
            File.ReadAllText(draft) == "原文档草稿", "");
        closePending = true;
        HandleDraftMessage(null, "close-answer", WsFields("action", "cancel"));
        check("取消关闭保留原稿", !closeConfirmed && !closePending && File.ReadAllText(draft) == "原文档草稿", "");
        closePending = true;
        HandleDraftMessage(null, "close-answer", WsFields("action", "workspace-close", "text", "工作区草稿"));
        check("工作区关窗不覆盖或清除原单文件草稿", closeConfirmed && !closePending &&
            File.ReadAllText(draft) == "原文档草稿", "");
        closeConfirmed = false;
        File.WriteAllText(source, "外部修改过的文稿");
        check("单文件外部改稿拒绝覆盖", SaveDocument("save-test", "本地修改").Contains("PATH_CHANGED") &&
            File.ReadAllText(source) == "外部修改过的文稿", "");
        string wrong = ReloadDocument(WsFields("id", "reload-wrong", "docId", "other"));
        check("重载拒绝错误身份", wrong.Contains("reload-wrong") && wrong.Contains("PATH_CHANGED") && currentMeta.Text == "初稿", "");
        File.WriteAllBytes(source, new byte[] { 0 });
        string invalid = ReloadDocument(WsFields("id", "reload-failed", "docId", id));
        check("重载失败返回原 id 并保留基线", invalid.Contains("reload-failed") && invalid.Contains("ENCODING") &&
            currentMeta.Text == "初稿", "");
        File.WriteAllText(source, "新版本");
        string ok = ReloadDocument(WsFields("id", "reload-ok", "docId", id));
        check("重载成功更新基线和正文", ok.Contains("reload-ok") && ok.Contains("doc-reload-result") &&
            ok.Contains("新版本") && currentMeta.Text == "新版本", "");
    }

    // ---------- 本地 Git（工作区 token 版）----------
    // 安全边界：
    // 1. 目标只能是当前工作区：页面只发 workspace token，宿主从 workspaceRoots 解析根路径；
    //    不接受页面传路径、命令、远程地址或参数（多余字段一律忽略）。
    // 2. 只用 ProcessStartInfo 启动本机 Git，UseShellExecute=false，参数整组固定构造后逐项加引号，不经过 shell。
    // 3. 命令白名单：rev-parse / --no-optional-locks status --porcelain=v2 --branch -z / remote / init /
    //    ls-files -- .sidelight / add -A / commit -m / pull --ff-only / push / push -u。
    // 4. 不提供 force、reset、merge、rebase 或任意 checkout；不自动 init 嵌套仓库，不自动提交，不加远程，不改 .gitignore。
    // 5. 不下载、不安装 Git；不读写 token/密码，GIT_TERMINAL_PROMPT=0，认证交给系统 Git 凭据管理器。

    const string GitSelfTestToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    class CapturedGitStream
    {
        public string Text = "";
        public bool Truncated;
    }

    class GitProcessResult
    {
        public int ExitCode = -1;
        public string Stdout = "";
        public string Stderr = "";
        public bool StdoutTruncated;
        public bool StderrTruncated;
        public bool TimedOut;
        public bool NotFound;
    }

    class GitStatusSnapshot
    {
        public string Branch;
        public string BranchState = "unknown";
        public string Upstream;
        public int Ahead;
        public int Behind;
        public bool HasUpstreamCounts;
        public bool UpstreamGone;
        public List<Dictionary<string, object>> Files = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> Conflicts = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> Staged = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> Modified = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> Untracked = new List<Dictionary<string, object>>();
    }

    static CapturedGitStream ReadGitStream(Stream stream, int limit)
    {
        byte[] captured = new byte[limit];
        int length = 0;
        bool truncated = false;
        byte[] buffer = new byte[8192];
        try
        {
            while (true)
            {
                int read = stream.Read(buffer, 0, buffer.Length);
                if (read <= 0) break;
                int space = limit - length;
                if (space > 0)
                {
                    int take = Math.Min(space, read);
                    Buffer.BlockCopy(buffer, 0, captured, length, take);
                    length += take;
                    if (take < read) truncated = true;
                }
                else
                {
                    truncated = true;
                }
            }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        string text = Encoding.UTF8.GetString(captured, 0, length);
        if (text.Length > 0 && text[0] == '\uFEFF') text = text.Substring(1);
        CapturedGitStream result = new CapturedGitStream();
        result.Text = text;
        result.Truncated = truncated;
        return result;
    }

    // Windows 参数引用（CommandLineToArgvW / C 运行时规则）：反斜杠只在引号前加倍，引号前加奇数个反斜杠。
    // .NET Framework 没有 ArgumentList，但 ProcessStartInfo.Arguments 是直接交给 CreateProcess 的单个字符串。
    static string QuoteWindowsArgument(string arg)
    {
        if (arg == null) arg = "";
        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char ch in arg)
        {
            if (ch == '\\')
            {
                backslashes += 1;
            }
            else if (ch == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0)
                {
                    sb.Append('\\', backslashes);
                    backslashes = 0;
                }
                sb.Append(ch);
            }
        }
        sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static string BuildWindowsArguments(string[] args)
    {
        StringBuilder sb = new StringBuilder();
        if (args == null) return "";
        for (int index = 0; index < args.Length; index++)
        {
            if (index > 0) sb.Append(' ');
            sb.Append(QuoteWindowsArgument(args[index]));
        }
        return sb.ToString();
    }

    static void KillGitProcessTree(Process process)
    {
        int pid = -1;
        try { pid = process.Id; } catch (Exception) { }
        if (pid > 0)
        {
            try
            {
                ProcessStartInfo killInfo = new ProcessStartInfo(
                    "taskkill.exe",
                    "/PID " + pid.ToString(System.Globalization.CultureInfo.InvariantCulture) + " /T /F");
                killInfo.UseShellExecute = false;
                killInfo.CreateNoWindow = true;
                killInfo.WindowStyle = ProcessWindowStyle.Hidden;
                using (Process killer = Process.Start(killInfo))
                {
                    if (killer != null) killer.WaitForExit(3000);
                }
            }
            catch (Exception) { }
        }
        try { if (!process.HasExited) process.Kill(); } catch (Exception) { }
    }

    static GitProcessResult RunGit(string workingDirectory, string[] args)
    {
        Process process = null;
        string[] executableNames = new string[] { "git.exe", "git" };
        foreach (string executableName in executableNames)
        {
            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = executableName;
            info.Arguments = BuildWindowsArguments(args);
            info.WorkingDirectory = workingDirectory;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            // 不让宿主进程环境里的 GIT_DIR 之类变量把 Git 目标改到别处；目标只能是 workingDirectory（当前工作区）。
            info.EnvironmentVariables.Remove("GIT_DIR");
            info.EnvironmentVariables.Remove("GIT_WORK_TREE");
            info.EnvironmentVariables.Remove("GIT_INDEX_FILE");
            info.EnvironmentVariables.Remove("GIT_OBJECT_DIRECTORY");
            info.EnvironmentVariables.Remove("GIT_ALTERNATE_OBJECT_DIRECTORIES");
            info.EnvironmentVariables.Remove("GIT_COMMON_DIR");
            info.EnvironmentVariables.Remove("GIT_NAMESPACE");
            info.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";
            info.EnvironmentVariables["LC_ALL"] = "C";
            info.EnvironmentVariables["LANG"] = "C";
            Process candidate = new Process();
            candidate.StartInfo = info;
            try
            {
                candidate.Start();
                process = candidate;
                break;
            }
            catch (Win32Exception)
            {
                candidate.Dispose();
            }
        }
        GitProcessResult result = new GitProcessResult();
        if (process == null)
        {
            result.NotFound = true;
            return result;
        }
        using (process)
        {
            Process running = process;
            CapturedGitStream outCapture = new CapturedGitStream();
            CapturedGitStream errCapture = new CapturedGitStream();
            Task outTask = Task.Run(delegate
            {
                outCapture = ReadGitStream(running.StandardOutput.BaseStream, MaxGitOutputBytes);
            });
            Task errTask = Task.Run(delegate
            {
                errCapture = ReadGitStream(running.StandardError.BaseStream, MaxGitOutputBytes);
            });
            bool exited = process.WaitForExit(GitTimeoutMs);
            if (!exited)
            {
                result.TimedOut = true;
                KillGitProcessTree(process);
                try { process.WaitForExit(3000); } catch (Exception) { }
            }
            try { Task.WaitAll(new Task[] { outTask, errTask }, 5000); } catch (AggregateException) { }
            if (!exited)
            {
                try { exited = process.HasExited; } catch (Exception) { exited = false; }
            }
            if (exited || result.TimedOut)
            {
                try { result.ExitCode = process.ExitCode; } catch (Exception) { result.ExitCode = -1; }
            }
            result.Stdout = outCapture.Text;
            result.Stderr = errCapture.Text;
            result.StdoutTruncated = outCapture.Truncated;
            result.StderrTruncated = errCapture.Truncated;
        }
        return result;
    }

    static string CombineGitOutput(GitProcessResult result)
    {
        string stdout = (result.Stdout ?? "").Trim();
        string stderr = (result.Stderr ?? "").Trim();
        if (stderr.Length == 0) return stdout;
        if (stdout.Length == 0) return stderr;
        return stderr + "\n" + stdout;
    }

    // 错误详情给用户看，但 URL 里嵌的 user:password/token 不能回显；仓库根绝对路径也不回给页面。
    static string SanitizeGitDetail(string raw, string root)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        string text = raw.Replace("\0", "").Replace("\r\n", "\n").Replace('\r', '\n').Trim();
        if (text.Length == 0) return null;
        text = System.Text.RegularExpressions.Regex.Replace(
            text,
            @"([A-Za-z][A-Za-z0-9+.-]*://)[^\s/@]+@",
            "$1***@");
        if (!string.IsNullOrEmpty(root))
        {
            string trimmed = root.TrimEnd('\\', '/');
            if (trimmed.Length >= 3)
            {
                text = System.Text.RegularExpressions.Regex.Replace(
                    text,
                    System.Text.RegularExpressions.Regex.Escape(trimmed),
                    "<仓库>",
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                string slashRoot = trimmed.Replace('\\', '/');
                if (slashRoot != trimmed)
                {
                    text = System.Text.RegularExpressions.Regex.Replace(
                        text,
                        System.Text.RegularExpressions.Regex.Escape(slashRoot),
                        "<仓库>",
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                }
            }
        }
        if (text.Length > MaxGitDetailChars)
        {
            text = text.Substring(0, MaxGitDetailChars) + "\n…";
        }
        return text;
    }

    static string GitRepoDisplayName(string root)
    {
        try
        {
            DirectoryInfo info = new DirectoryInfo(root);
            if (!string.IsNullOrEmpty(info.Name) && info.Name != root && info.Name.IndexOf('\\') < 0 && info.Name.IndexOf('/') < 0)
            {
                return info.Name;
            }
        }
        catch (Exception) { }
        return "Git 仓库";
    }

    static string NormalizeComparablePath(string path)
    {
        string full = Path.GetFullPath(path);
        string pathRoot = Path.GetPathRoot(full);
        if (!string.Equals(full, pathRoot, StringComparison.OrdinalIgnoreCase))
        {
            full = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }
        return full;
    }

    static bool GitPathsEqual(string a, string b)
    {
        try
        {
            return string.Equals(NormalizeComparablePath(a), NormalizeComparablePath(b), StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception)
        {
            return false;
        }
    }

    // 识别当前位置所在的仓库；不是仓库返回 NOT_A_REPO（不是异常，inspect 用它给 isRepo=false）。
    static bool ProbeGitRepository(string startDirectory, out string repoRoot, out bool bare, out string error, out string detail)
    {
        repoRoot = null;
        bare = false;
        error = null;
        detail = null;
        if (string.IsNullOrEmpty(startDirectory) || !Directory.Exists(startDirectory))
        {
            error = "WORKSPACE_GONE";
            return false;
        }
        GitProcessResult top = RunGit(startDirectory, new string[] { "rev-parse", "--show-toplevel" });
        if (top.NotFound) { error = "GIT_NOT_FOUND"; return false; }
        if (top.TimedOut) { error = "TIMEOUT"; return false; }
        if (top.StdoutTruncated) { error = "OUTPUT_TOO_LARGE"; return false; }
        if (top.ExitCode == 0)
        {
            string raw = (top.Stdout ?? "").Trim();
            if (raw.Length > 0)
            {
                try
                {
                    string full = NormalizeComparablePath(raw);
                    if (Directory.Exists(full)) { repoRoot = full; return true; }
                }
                catch (Exception) { }
                error = "NOT_A_REPO";
                return false;
            }
        }
        string topDetail = top.ExitCode != 0 ? CombineGitOutput(top) : null;
        // 工作区本身可能是裸仓库（没有工作树，--show-toplevel 会失败）。
        GitProcessResult bareProbe = RunGit(startDirectory, new string[] { "rev-parse", "--is-bare-repository" });
        if (bareProbe.NotFound) { error = "GIT_NOT_FOUND"; return false; }
        if (bareProbe.TimedOut) { error = "TIMEOUT"; return false; }
        if (bareProbe.StdoutTruncated) { error = "OUTPUT_TOO_LARGE"; return false; }
        if (bareProbe.ExitCode == 0 && (bareProbe.Stdout ?? "").Trim() == "true")
        {
            try
            {
                string dir = NormalizeComparablePath(startDirectory);
                if (Directory.Exists(dir)) { repoRoot = dir; bare = true; return true; }
            }
            catch (Exception) { }
        }
        error = "NOT_A_REPO";
        detail = topDetail;
        return false;
    }

    // `.sidelight/` 只写进 `.git/info/exclude`（用 git rev-parse --git-path 兼容 linked worktree），
    // 不改用户 `.gitignore`。文件不存在就创建，已有一行等价规则就不重复追加。
    static bool EnsureGitSidelightExcluded(string root, out string detail)
    {
        detail = null;
        GitProcessResult result = RunGit(root, new string[] { "rev-parse", "--git-path", "info/exclude" });
        if (result.NotFound) { detail = "未找到 Git。"; return false; }
        if (result.TimedOut) { detail = "读取 .git/info/exclude 路径超时。"; return false; }
        if (result.ExitCode != 0 || result.StdoutTruncated)
        {
            detail = CombineGitOutput(result);
            return false;
        }
        string relative = (result.Stdout ?? "").Trim();
        if (relative.Length == 0) { detail = "Git 没有返回 info/exclude 路径。"; return false; }
        try
        {
            string excludePath = Path.IsPathRooted(relative) ? Path.GetFullPath(relative) : Path.GetFullPath(Path.Combine(root, relative));
            string directory = Path.GetDirectoryName(excludePath);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            string existing = File.Exists(excludePath) ? File.ReadAllText(excludePath, Encoding.UTF8) : "";
            string[] lines = existing.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
            foreach (string line in lines)
            {
                string trimmed = line.Trim();
                if (trimmed == ".sidelight/" || trimmed == ".sidelight" || trimmed == "/.sidelight/" || trimmed == "/.sidelight") return true;
            }
            string prefix = existing.Length > 0 && !existing.EndsWith("\n") ? "\n" : "";
            File.AppendAllText(excludePath, prefix + ".sidelight/\n", new UTF8Encoding(false));
            return true;
        }
        catch (Exception ex)
        {
            detail = "写入 .git/info/exclude 失败：" + ex.Message;
            return false;
        }
    }

    static Dictionary<string, object> BuildGitReply(string id, string requestType, string error, string detail, Dictionary<string, object> extra, string root)
    {
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["v"] = 1;
        reply["type"] = requestType + "-result";
        reply["id"] = id;
        reply["ok"] = error == null;
        if (error != null) reply["error"] = error;
        string safeDetail = SanitizeGitDetail(detail, root);
        if (!string.IsNullOrEmpty(safeDetail)) reply["detail"] = safeDetail;
        if (extra != null)
        {
            foreach (KeyValuePair<string, object> pair in extra) reply[pair.Key] = pair.Value;
        }
        return reply;
    }

    static bool GitReplyOk(Dictionary<string, object> reply)
    {
        return reply != null && reply.ContainsKey("ok") && reply["ok"] is bool && (bool)reply["ok"];
    }

    static void LogGitReply(Dictionary<string, object> reply)
    {
        // 不记录提交信息、仓库路径或 git 原始错误，避免把私密内容写进宿主日志。
        string error = reply != null && reply.ContainsKey("error") ? Convert.ToString(reply["error"]) : null;
        Log("git reply ok=" + (GitReplyOk(reply) ? "true" : "false") + (string.IsNullOrEmpty(error) ? "" : " error=" + error));
    }

    static void PostGitReply(CoreWebView2 page, Dictionary<string, object> reply)
    {
        if (page == null || reply == null) return;
        string payload = json.Serialize(reply);
        Action send = delegate
        {
            try { page.PostWebMessageAsJson(payload); }
            catch (Exception ex) { Log("git reply failed " + ex.GetType().Name); }
        };
        try
        {
            if (mainForm != null && mainForm.IsHandleCreated && mainForm.InvokeRequired)
            {
                mainForm.BeginInvoke(send);
                return;
            }
        }
        catch (Exception) { }
        send();
    }

    static string GitMessageId(Dictionary<string, object> msg)
    {
        string rawId = msg != null && msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : null;
        if (string.IsNullOrEmpty(rawId) || rawId.Length > 128) return Guid.NewGuid().ToString("N");
        return rawId;
    }

    static bool IsGitRequestType(string type)
    {
        return type == "git-inspect" || type == "git-init" || type == "git-commit" || type == "git-pull" || type == "git-push";
    }

    static void HandleGitMessage(CoreWebView2 page, string type, Dictionary<string, object> msg)
    {
        string id = GitMessageId(msg);
        if (!IsGitRequestType(type))
        {
            PostGitReply(page, BuildGitReply(id, type, "BAD_REQUEST", null, null, null));
            return;
        }
        // 只读 token，不读 msg 里的 path / command / remote / args 之类字段。
        object rawToken;
        string token = msg != null && msg.TryGetValue("token", out rawToken) ? rawToken as string : null;
        string root;
        if (!IsValidWorkspaceToken(token) || !workspaceRoots.TryGetValue(token, out root) || string.IsNullOrEmpty(root))
        {
            Dictionary<string, object> rejected = BuildGitReply(id, type, "BAD_TOKEN", null, null, null);
            LogGitReply(rejected);
            PostGitReply(page, rejected);
            return;
        }
        if (!Directory.Exists(root))
        {
            Dictionary<string, object> gone = BuildGitReply(id, type, "WORKSPACE_GONE", null, null, root);
            LogGitReply(gone);
            PostGitReply(page, gone);
            return;
        }
        if (Interlocked.CompareExchange(ref gitBusy, 1, 0) != 0)
        {
            PostGitReply(page, BuildGitReply(id, type, "BUSY", null, null, root));
            return;
        }
        string message = null;
        if (type == "git-commit" && msg != null)
        {
            object rawMessage;
            if (msg.TryGetValue("message", out rawMessage)) message = rawMessage as string;
        }
        string capturedRoot = root;
        Task.Run(delegate
        {
            try
            {
                Dictionary<string, object> reply = ExecuteGitRequest(id, type, message, capturedRoot);
                LogGitReply(reply);
                PostGitReply(page, reply);
            }
            catch (Exception ex)
            {
                Log("git operation failed " + ex.GetType().Name);
                PostGitReply(page, BuildGitReply(id, type, "GIT_FAILED", null, null, capturedRoot));
            }
            finally
            {
                Interlocked.Exchange(ref gitBusy, 0);
            }
        });
    }

    static Dictionary<string, object> ExecuteGitRequest(string id, string type, string message, string workspaceRoot)
    {
        string error = null;
        string detail = null;
        Dictionary<string, object> extra = null;
        string detailRoot = workspaceRoot;
        if (type == "git-inspect")
        {
            string repoRootForDetail;
            extra = InspectGit(workspaceRoot, out error, out detail, out repoRootForDetail);
            if (!string.IsNullOrEmpty(repoRootForDetail)) detailRoot = repoRootForDetail;
        }
        else if (type == "git-init")
        {
            extra = InitGit(workspaceRoot, out error, out detail);
        }
        else if (type == "git-commit")
        {
            error = CommitGit(workspaceRoot, message, out detail);
        }
        else if (type == "git-pull")
        {
            error = PullGit(workspaceRoot, out detail);
        }
        else if (type == "git-push")
        {
            error = PushGit(workspaceRoot, out detail);
        }
        else
        {
            error = "BAD_REQUEST";
        }
        return BuildGitReply(id, type, error, detail, extra, detailRoot);
    }

    static string NormalizeGitXY(string xy)
    {
        if (string.IsNullOrEmpty(xy) || xy.Length < 2) return "  ";
        char x = xy[0] == '.' ? ' ' : xy[0];
        char y = xy[1] == '.' ? ' ' : xy[1];
        return new string(new char[] { x, y });
    }

    static void AddGitStatusFile(GitStatusSnapshot snapshot, string xy, string path, string originalPath, bool conflictRecord, bool untracked)
    {
        Dictionary<string, object> file = new Dictionary<string, object>();
        file["path"] = path;
        file["status"] = xy;
        if (!string.IsNullOrEmpty(originalPath)) file["originalPath"] = originalPath;
        snapshot.Files.Add(file);
        if (untracked) { snapshot.Untracked.Add(file); return; }
        if (conflictRecord) { snapshot.Conflicts.Add(file); return; }
        if (xy.Length >= 2)
        {
            if (xy[0] != ' ') snapshot.Staged.Add(file);
            if (xy[1] != ' ') snapshot.Modified.Add(file);
        }
    }

    // `git status --porcelain=v2 --branch -z` 的解析：-z 下路径不转义，字段以 NUL 分隔。
    // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    // 2 <XY> ... <X><score> <path>\0<origPath>
    // u <XY> ... <path>
    // ? <path>
    static bool TryParseGitStatusV2(string output, out GitStatusSnapshot snapshot)
    {
        snapshot = new GitStatusSnapshot();
        if (string.IsNullOrEmpty(output)) return true;
        string[] fields = output.Split('\0');
        int index = 0;
        while (index < fields.Length)
        {
            string entry = fields[index];
            index += 1;
            if (entry.Length == 0) continue;
            if (entry.StartsWith("# ", StringComparison.Ordinal))
            {
                string line = entry.Substring(2);
                if (line.StartsWith("branch.oid ", StringComparison.Ordinal))
                {
                    string oid = line.Substring("branch.oid ".Length).Trim();
                    if (oid == "(initial)") snapshot.BranchState = "unborn";
                }
                else if (line.StartsWith("branch.head ", StringComparison.Ordinal))
                {
                    string head = line.Substring("branch.head ".Length).Trim();
                    if (head == "(detached)")
                    {
                        snapshot.Branch = null;
                        snapshot.BranchState = "detached";
                    }
                    else
                    {
                        snapshot.Branch = head;
                        if (snapshot.BranchState != "unborn") snapshot.BranchState = "branch";
                    }
                }
                else if (line.StartsWith("branch.upstream ", StringComparison.Ordinal))
                {
                    snapshot.Upstream = line.Substring("branch.upstream ".Length).Trim();
                }
                else if (line.StartsWith("branch.ab ", StringComparison.Ordinal))
                {
                    string rest = line.Substring("branch.ab ".Length).Trim();
                    string[] parts = rest.Split(' ');
                    foreach (string part in parts)
                    {
                        if (part.StartsWith("+", StringComparison.Ordinal)) int.TryParse(part.Substring(1), out snapshot.Ahead);
                        else if (part.StartsWith("-", StringComparison.Ordinal)) int.TryParse(part.Substring(1), out snapshot.Behind);
                    }
                    snapshot.HasUpstreamCounts = true;
                }
                continue;
            }
            char kind = entry[0];
            if (kind == '?' && entry.Length > 2 && entry[1] == ' ')
            {
                AddGitStatusFile(snapshot, "??", entry.Substring(2), null, false, true);
                continue;
            }
            if (kind == '1' || kind == '2')
            {
                int limit = kind == '1' ? 9 : 10;
                string[] parts = entry.Split(new char[] { ' ' }, limit);
                if (parts.Length < limit) continue;
                string xy = NormalizeGitXY(parts[1]);
                string path = parts[limit - 1];
                if (path.Length == 0) continue;
                string originalPath = null;
                if (kind == '2')
                {
                    if (index < fields.Length) originalPath = fields[index];
                    index += 1;
                }
                AddGitStatusFile(snapshot, xy, path, originalPath, false, false);
                continue;
            }
            if (kind == 'u')
            {
                string[] parts = entry.Split(new char[] { ' ' }, 11);
                if (parts.Length < 11) continue;
                string xy = NormalizeGitXY(parts[1]);
                string path = parts[10];
                if (path.Length == 0) continue;
                AddGitStatusFile(snapshot, xy, path, null, true, false);
                continue;
            }
            // '!'（ignored）不请求；未知记录忽略。
        }
        // 文档：branch.ab 只在有上游且上游引用存在时出现；只有 branch.upstream 没有 branch.ab = 上游已删除。
        if (!string.IsNullOrEmpty(snapshot.Upstream) && !snapshot.HasUpstreamCounts) snapshot.UpstreamGone = true;
        if (snapshot.BranchState == "unknown" && !string.IsNullOrEmpty(snapshot.Branch)) snapshot.BranchState = "branch";
        return true;
    }

    static bool TryReadGitRemotes(string repoRoot, out List<string> remotes, out string error, out string detail)
    {
        remotes = new List<string>();
        error = null;
        detail = null;
        GitProcessResult result = RunGit(repoRoot, new string[] { "remote" });
        if (result.NotFound) { error = "GIT_NOT_FOUND"; return false; }
        if (result.TimedOut) { error = "TIMEOUT"; return false; }
        if (result.StdoutTruncated) { error = "OUTPUT_TOO_LARGE"; return false; }
        if (result.ExitCode != 0) { error = "GIT_FAILED"; detail = CombineGitOutput(result); return false; }
        string[] lines = (result.Stdout ?? "").Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        foreach (string raw in lines)
        {
            string name = raw.Trim();
            if (name.Length > 0) remotes.Add(name);
        }
        return true;
    }

    // 只读检查：一次返回安装情况、仓库信息、分支/同步、进行中的合并状态、文件分组与远程列表。
    static Dictionary<string, object> InspectGit(string workspaceRoot, out string error, out string detail, out string detailRoot)
    {
        error = null;
        detail = null;
        detailRoot = workspaceRoot;
        Dictionary<string, object> extra = new Dictionary<string, object>();
        extra["installed"] = false;
        extra["isRepo"] = false;
        extra["workspaceName"] = WorkspaceDisplayName(workspaceRoot);

        GitProcessResult version = RunGit(workspaceRoot, new string[] { "--version" });
        if (version.NotFound) return extra;
        if (version.TimedOut) { error = "TIMEOUT"; return extra; }
        extra["installed"] = true;

        string repoRoot;
        bool bare;
        string probeError;
        string probeDetail;
        bool probeOk = ProbeGitRepository(workspaceRoot, out repoRoot, out bare, out probeError, out probeDetail);
        if (!probeOk)
        {
            if (probeError == "NOT_A_REPO")
            {
                extra["isRepo"] = false;
                extra["insideParent"] = false;
                extra["bare"] = false;
                detail = probeDetail;
                return extra;
            }
            if (probeError == "GIT_NOT_FOUND") { extra["installed"] = false; return extra; }
            error = probeError;
            detail = probeDetail;
            return extra;
        }

        detailRoot = repoRoot;
        bool insideParent = !bare && !GitPathsEqual(repoRoot, workspaceRoot);
        extra["isRepo"] = true;
        extra["bare"] = bare;
        extra["insideParent"] = insideParent;
        extra["repoName"] = GitRepoDisplayName(repoRoot);
        extra["branch"] = null;
        extra["branchState"] = "unknown";
        extra["upstream"] = null;
        extra["upstreamGone"] = false;
        extra["ahead"] = 0;
        extra["behind"] = 0;
        extra["merging"] = false;
        extra["rebasing"] = false;
        extra["cherryPicking"] = false;
        extra["files"] = new List<Dictionary<string, object>>();
        extra["conflicts"] = new List<Dictionary<string, object>>();
        extra["staged"] = new List<Dictionary<string, object>>();
        extra["modified"] = new List<Dictionary<string, object>>();
        extra["untracked"] = new List<Dictionary<string, object>>();
        extra["remotes"] = new List<string>();

        List<string> remotes;
        string remoteError;
        string remoteDetail;
        if (!TryReadGitRemotes(repoRoot, out remotes, out remoteError, out remoteDetail))
        {
            error = remoteError;
            detail = remoteDetail;
            return extra;
        }
        extra["remotes"] = remotes;
        if (bare) return extra;

        GitProcessResult statusResult = RunGit(repoRoot, new string[]
        {
            "--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"
        });
        if (statusResult.NotFound) { extra["installed"] = false; return extra; }
        if (statusResult.TimedOut) { error = "TIMEOUT"; return extra; }
        if (statusResult.StdoutTruncated) { error = "OUTPUT_TOO_LARGE"; return extra; }
        if (statusResult.ExitCode != 0)
        {
            error = "GIT_FAILED";
            detail = CombineGitOutput(statusResult);
            return extra;
        }
        GitStatusSnapshot snapshot;
        if (!TryParseGitStatusV2(statusResult.Stdout, out snapshot)) { error = "GIT_FAILED"; return extra; }
        extra["branch"] = snapshot.Branch;
        extra["branchState"] = snapshot.BranchState;
        extra["upstream"] = snapshot.Upstream;
        extra["upstreamGone"] = snapshot.UpstreamGone;
        extra["ahead"] = snapshot.Ahead;
        extra["behind"] = snapshot.Behind;
        extra["files"] = snapshot.Files;
        extra["conflicts"] = snapshot.Conflicts;
        extra["staged"] = snapshot.Staged;
        extra["modified"] = snapshot.Modified;
        extra["untracked"] = snapshot.Untracked;

        // 合并/变基/拣选状态看 git 自己的元数据文件（只读）。
        GitProcessResult gitDirResult = RunGit(repoRoot, new string[] { "rev-parse", "--git-dir" });
        if (gitDirResult.NotFound) { extra["installed"] = false; return extra; }
        if (gitDirResult.TimedOut) { error = "TIMEOUT"; return extra; }
        if (gitDirResult.StdoutTruncated) { error = "OUTPUT_TOO_LARGE"; return extra; }
        if (gitDirResult.ExitCode != 0)
        {
            error = "GIT_FAILED";
            detail = CombineGitOutput(gitDirResult);
            return extra;
        }
        string gitDirRaw = (gitDirResult.Stdout ?? "").Trim();
        if (gitDirRaw.Length > 0)
        {
            try
            {
                string gitDir = Path.IsPathRooted(gitDirRaw)
                    ? Path.GetFullPath(gitDirRaw)
                    : Path.GetFullPath(Path.Combine(repoRoot, gitDirRaw));
                extra["merging"] = File.Exists(Path.Combine(gitDir, "MERGE_HEAD"));
                extra["cherryPicking"] = File.Exists(Path.Combine(gitDir, "CHERRY_PICK_HEAD"));
                extra["rebasing"] = Directory.Exists(Path.Combine(gitDir, "rebase-merge"))
                    || Directory.Exists(Path.Combine(gitDir, "rebase-apply"));
            }
            catch (Exception) { }
        }
        return extra;
    }

    // 只允许当前工作区根就是仓库根（非裸仓库）；在上级仓库内或不在这里时一律不做写操作。
    static bool RequireGitWorktreeRoot(string workspaceRoot, out string error, out string detail)
    {
        error = null;
        detail = null;
        string repoRoot;
        bool bare;
        string probeError;
        string probeDetail;
        if (!ProbeGitRepository(workspaceRoot, out repoRoot, out bare, out probeError, out probeDetail))
        {
            error = probeError;
            detail = probeDetail;
            return false;
        }
        if (bare) { error = "BARE_REPO"; return false; }
        if (!GitPathsEqual(repoRoot, workspaceRoot)) { error = "INSIDE_PARENT_REPO"; return false; }
        return true;
    }

    // 只对当前工作区根：`git init`（不传 -b，遵循 init.defaultBranch）；成功后写 info/exclude。
    // 不自动提交、不加远程、不改 .gitignore；在上级仓库内拒绝初始化嵌套仓库。
    static Dictionary<string, object> InitGit(string workspaceRoot, out string error, out string detail)
    {
        error = null;
        detail = null;
        Dictionary<string, object> extra = new Dictionary<string, object>();
        string repoRoot;
        bool bare;
        string probeError;
        string probeDetail;
        if (ProbeGitRepository(workspaceRoot, out repoRoot, out bare, out probeError, out probeDetail))
        {
            if (bare) { error = "BARE_REPO"; return null; }
            if (!GitPathsEqual(repoRoot, workspaceRoot)) { error = "INSIDE_PARENT_REPO"; return null; }
            if (!EnsureGitSidelightExcluded(workspaceRoot, out detail)) { error = "EXCLUDE_FAILED"; return null; }
            extra["initialized"] = false;
            extra["already"] = true;
            extra["repoName"] = GitRepoDisplayName(repoRoot);
            return extra;
        }
        if (probeError != "NOT_A_REPO")
        {
            error = probeError;
            detail = probeDetail;
            return null;
        }
        GitProcessResult init = RunGit(workspaceRoot, new string[] { "init" });
        if (init.NotFound) { error = "GIT_NOT_FOUND"; return null; }
        if (init.TimedOut) { error = "TIMEOUT"; return null; }
        if (init.StdoutTruncated || init.StderrTruncated) { error = "OUTPUT_TOO_LARGE"; return null; }
        if (init.ExitCode != 0)
        {
            error = "INIT_FAILED";
            detail = CombineGitOutput(init);
            return null;
        }
        string excludeDetail;
        if (!EnsureGitSidelightExcluded(workspaceRoot, out excludeDetail))
        {
            error = "EXCLUDE_FAILED";
            detail = excludeDetail;
            return null;
        }
        extra["initialized"] = true;
        extra["already"] = false;
        extra["repoName"] = WorkspaceDisplayName(workspaceRoot);
        return extra;
    }

    static string CommitGit(string root, string rawMessage, out string detail)
    {
        detail = null;
        string rootError;
        if (!RequireGitWorktreeRoot(root, out rootError, out detail)) return rootError;
        if (rawMessage == null) return "BAD_MESSAGE";
        string message = rawMessage.Replace("\r\n", "\n").Replace('\r', '\n').Trim();
        if (message.Length == 0) return "BAD_MESSAGE";
        if (message.Length > MaxGitMessageLength) return "BAD_MESSAGE";
        if (message.IndexOf('\0') >= 0) return "BAD_MESSAGE";

        string excludeDetail;
        if (!EnsureGitSidelightExcluded(root, out excludeDetail))
        {
            detail = excludeDetail;
            return "EXCLUDE_FAILED";
        }

        // 已跟踪的 `.sidelight` 不受 info/exclude 约束。先检查并在暂存之前拒绝，避免把缓存带进提交。
        GitProcessResult tracked = RunGit(root, new string[] { "ls-files", "--", ".sidelight" });
        if (tracked.NotFound) return "GIT_NOT_FOUND";
        if (tracked.TimedOut) return "TIMEOUT";
        if (tracked.StdoutTruncated) return "OUTPUT_TOO_LARGE";
        if (tracked.ExitCode != 0)
        {
            detail = CombineGitOutput(tracked);
            return "GIT_FAILED";
        }
        if (!string.IsNullOrEmpty((tracked.Stdout ?? "").Trim())) return "SIDELIGHT_TRACKED";

        GitProcessResult add = RunGit(root, new string[] { "add", "-A" });
        if (add.NotFound) return "GIT_NOT_FOUND";
        if (add.TimedOut) return "TIMEOUT";
        if (add.StdoutTruncated || add.StderrTruncated) return "OUTPUT_TOO_LARGE";
        if (add.ExitCode != 0)
        {
            detail = CombineGitOutput(add);
            return "ADD_FAILED";
        }

        GitProcessResult commit = RunGit(root, new string[] { "commit", "-m", message });
        if (commit.NotFound) return "GIT_NOT_FOUND";
        if (commit.TimedOut) return "TIMEOUT";
        if (commit.ExitCode != 0)
        {
            string output = CombineGitOutput(commit);
            string lower = output.ToLowerInvariant();
            if (lower.Contains("nothing to commit") || lower.Contains("nothing added to commit") || lower.Contains("no changes added to commit"))
            {
                return "NOTHING_TO_COMMIT";
            }
            if (LooksLikeIdentityFailure(lower))
            {
                detail = output;
                return "IDENTITY_MISSING";
            }
            detail = output;
            return "COMMIT_FAILED";
        }
        return null;
    }

    static bool ContainsAny(string haystack, string[] needles)
    {
        foreach (string needle in needles)
        {
            if (haystack.Contains(needle)) return true;
        }
        return false;
    }

    static bool LooksLikeIdentityFailure(string lower)
    {
        return ContainsAny(lower, new string[] {
            "please tell me who you are", "unable to auto-detect email address", "unable to auto-detect email",
            "author identity unknown", "committer identity unknown", "empty ident name",
            "no email was given and auto-detection is disabled"
        });
    }

    static string ClassifyRemoteFailure(string output, bool pull)
    {
        string lower = (output ?? "").ToLowerInvariant();
        if (ContainsAny(lower, new string[] {
            "could not read username", "could not read password", "terminal prompts disabled",
            "authentication failed", "permission denied", "host key verification failed",
            "invalid username or password", "invalid username or token",
            "the requested url returned error: 401", "the requested url returned error: 403"
        }))
        {
            return "AUTH_FAILED";
        }
        if (ContainsAny(lower, new string[] {
            "could not resolve host", "unable to access", "failed to connect", "could not read from remote repository",
            "connection timed out", "network is unreachable", "could not resolve hostname"
        }))
        {
            return "NETWORK_FAILED";
        }
        if (pull)
        {
            if (ContainsAny(lower, new string[] {
                "not possible to fast-forward", "divergent branches", "need to specify how to reconcile",
                "cannot fast-forward", "would be overwritten by merge", "overwritten by merge"
            }))
            {
                return "FF_ONLY_FAILED";
            }
            if (ContainsAny(lower, new string[] {
                "no tracking information", "there is no tracking information for the current branch",
                "no upstream configured", "you are not currently on a branch"
            }))
            {
                return "NO_UPSTREAM";
            }
            return "PULL_FAILED";
        }
        if (ContainsAny(lower, new string[] {
            "no configured push destination", "no remote repository specified", "does not appear to be a git repository"
        }))
        {
            return "NO_REMOTE";
        }
        if (ContainsAny(lower, new string[] {
            "has no upstream branch", "no upstream configured", "no upstream branch", "you are not currently on a branch"
        }))
        {
            return "NO_UPSTREAM";
        }
        if (ContainsAny(lower, new string[] { "[rejected]", "non-fast-forward", "fetch first", "updates were rejected" }))
        {
            return "PUSH_REJECTED";
        }
        return "PUSH_FAILED";
    }

    static string PullGit(string root, out string detail)
    {
        detail = null;
        string rootError;
        if (!RequireGitWorktreeRoot(root, out rootError, out detail)) return rootError;
        GitProcessResult result = RunGit(root, new string[] { "pull", "--ff-only" });
        if (result.NotFound) return "GIT_NOT_FOUND";
        if (result.TimedOut) return "TIMEOUT";
        if (result.ExitCode == 0) return null;
        string output = CombineGitOutput(result);
        detail = output;
        return ClassifyRemoteFailure(output, true);
    }

    static string ReadGitBranchForRemote(string root, out GitStatusSnapshot snapshot, out string detail)
    {
        snapshot = null;
        detail = null;
        GitProcessResult result = RunGit(root, new string[]
        {
            "--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z"
        });
        if (result.NotFound) return "GIT_NOT_FOUND";
        if (result.TimedOut) return "TIMEOUT";
        if (result.StdoutTruncated) return "OUTPUT_TOO_LARGE";
        if (result.ExitCode != 0)
        {
            detail = CombineGitOutput(result);
            return "GIT_FAILED";
        }
        GitStatusSnapshot parsed;
        if (!TryParseGitStatusV2(result.Stdout, out parsed)) return "GIT_FAILED";
        snapshot = parsed;
        return null;
    }

    // 普通 push（已有上游且上游引用存在）或首次发布：无有效上游时只在 origin / 唯一远程上
    // 执行 `git push -u <remote> <branch>`；多个远程且没有 origin 时不猜。绝不 force。
    static string PushGit(string root, out string detail)
    {
        detail = null;
        string rootError;
        if (!RequireGitWorktreeRoot(root, out rootError, out detail)) return rootError;
        GitStatusSnapshot snapshot;
        string statusError = ReadGitBranchForRemote(root, out snapshot, out detail);
        if (statusError != null) return statusError;
        if (snapshot.BranchState == "detached" || string.IsNullOrEmpty(snapshot.Branch)) return "DETACHED_HEAD";
        if (snapshot.BranchState == "unborn") return "UNBORN_BRANCH";
        bool hasUpstream = !string.IsNullOrEmpty(snapshot.Upstream) && !snapshot.UpstreamGone;
        string[] args;
        if (hasUpstream)
        {
            args = new string[] { "push" };
        }
        else
        {
            List<string> remotes;
            string remoteError;
            if (!TryReadGitRemotes(root, out remotes, out remoteError, out detail)) return remoteError;
            string remote = null;
            foreach (string name in remotes)
            {
                if (name == "origin") { remote = "origin"; break; }
            }
            if (remote == null)
            {
                if (remotes.Count == 0) return "NO_REMOTE";
                if (remotes.Count > 1) return "MULTIPLE_REMOTES";
                remote = remotes[0];
            }
            if (remote.Length == 0 || remote[0] == '-' || snapshot.Branch[0] == '-') return "BAD_REQUEST";
            args = new string[] { "push", "-u", remote, snapshot.Branch };
        }
        GitProcessResult result = RunGit(root, args);
        if (result.NotFound) return "GIT_NOT_FOUND";
        if (result.TimedOut) return "TIMEOUT";
        if (result.ExitCode == 0) return null;
        string output = CombineGitOutput(result);
        detail = output;
        return ClassifyRemoteFailure(output, false);
    }

    // 仅命令行验收入口，不接页面消息：`Sidelight.exe --git-selftest <workspace> <inspect|init|commit|pull|push> <out.json> [message]`。
    // 用固定测试 token 把 <workspace> 注册进 workspaceRoots，再走与页面消息相同的 ExecuteGitRequest。
    static void RunGitSelfTest(string[] args)
    {
        string action = args[2];
        string outPath = args[3];
        string type = "git-" + action;
        bool allowed = type == "git-inspect" || type == "git-init" || type == "git-commit" || type == "git-pull" || type == "git-push";
        Dictionary<string, object> reply;
        if (!allowed)
        {
            reply = BuildGitReply("selftest", "git-inspect", "BAD_REQUEST", null, null, null);
        }
        else
        {
            try
            {
                string root = NormalizeWorkspaceRoot(args[1]);
                RegisterWorkspaceForTest(GitSelfTestToken, root);
                string message = type == "git-commit" && args.Length > 4 ? args[4] : null;
                reply = ExecuteGitRequest("selftest", type, message, root);
            }
            catch (Exception)
            {
                reply = BuildGitReply("selftest", type, "GIT_FAILED", null, null, null);
            }
        }
        try
        {
            File.WriteAllText(outPath, json.Serialize(reply), new UTF8Encoding(false));
        }
        catch (Exception)
        {
            Environment.Exit(1);
        }
        Environment.Exit(GitReplyOk(reply) ? 0 : 1);
    }

    static string SaveDocument(string id, string text)
    {
        if (currentPath == null || currentMeta == null) return EncodeError(id, "FILE_GONE");
        if (text.Length > 32 * 1024 * 1024) return EncodeError(id, "TOO_LARGE");
        DocMeta meta = currentMeta;
        if (text == meta.Text) return EncodeOk(id, meta.Size, meta.Mtime);

        string resolved = Resolve(currentPath);
        string name = SafeFileName(resolved);
        try
        {
            if (!File.Exists(resolved)) return EncodeError(id, "FILE_GONE");
            if ((File.GetAttributes(resolved) & FileAttributes.ReadOnly) != 0)
            {
                Log("save rejected error=READONLY file=" + name);
                return EncodeError(id, "READONLY");
            }
            if (File.GetLastWriteTimeUtc(resolved).Ticks != meta.Mtime || new FileInfo(resolved).Length != meta.Size)
            {
                Log("save rejected error=PATH_CHANGED file=" + name);
                return EncodeError(id, "PATH_CHANGED");
            }

            string trimmed = text.TrimEnd('\n');
            string bodyLf = meta.EndsWithNewline ? trimmed + "\n" : trimmed;
            string body;
            if (meta.Eol == "mixed")
            {
                string[] lines = bodyLf.Split('\n');
                if (lines.Length != meta.LineCount || meta.LineEols == null || meta.LineEols.Length != lines.Length - 1)
                {
                    Log("save rejected error=EOL_MISMATCH file=" + name);
                    return EncodeError(id, "EOL_MISMATCH");
                }
                StringBuilder sb = new StringBuilder();
                for (int index = 0; index < lines.Length; index++)
                {
                    sb.Append(lines[index]);
                    if (index < lines.Length - 1) sb.Append(meta.LineEols[index] == "crlf" ? "\r\n" : "\n");
                }
                body = sb.ToString();
            }
            else if (meta.Eol == "crlf")
            {
                body = bodyLf.Replace("\n", "\r\n");
            }
            else
            {
                body = bodyLf;
            }

            byte[] payload;
            try { payload = EncodeText(meta, body); }
            catch (EncoderFallbackException)
            {
                Log("save rejected error=ENCODING file=" + name);
                return EncodeError(id, "ENCODING");
            }
            try { AtomicWrite(resolved, payload); }
            catch (UnauthorizedAccessException) { Log("save failed error=READONLY file=" + name); return EncodeError(id, "READONLY"); }
            catch (IOException) { Log("save failed error=FILE_LOCKED file=" + name); return EncodeError(id, "FILE_LOCKED"); }
            catch (Exception ex) { Log("save failed error=IO file=" + name + " " + ex.GetType().Name); return EncodeError(id, "IO"); }

            meta.Text = text;
            meta.Size = payload.Length;
            meta.Mtime = File.GetLastWriteTimeUtc(resolved).Ticks;
            Log("save ok file=" + name + " bytes=" + payload.Length);
            return EncodeOk(id, payload.Length, meta.Mtime);
        }
        catch (UnauthorizedAccessException) { return EncodeError(id, "READONLY"); }
        catch (IOException) { return EncodeError(id, "FILE_LOCKED"); }
        catch (Exception ex) { Log("save failed error=IO " + ex.GetType().Name); return EncodeError(id, "IO"); }
    }

    static byte[] EncodeText(DocMeta meta, string body)
    {
        byte[] content;
        if (meta.Encoding == "gbk") content = StrictGbk.GetBytes(body);
        else if (meta.Encoding == "utf-16le") content = new UnicodeEncoding(false, false, true).GetBytes(body);
        else if (meta.Encoding == "utf-16be") content = new UnicodeEncoding(true, false, true).GetBytes(body);
        else content = StrictUtf8.GetBytes(body);
        if (!meta.Bom) return content;
        byte[] preamble;
        if (meta.Encoding == "utf-16le") preamble = new byte[] { 0xFF, 0xFE };
        else if (meta.Encoding == "utf-16be") preamble = new byte[] { 0xFE, 0xFF };
        else preamble = new byte[] { 0xEF, 0xBB, 0xBF };
        byte[] result = new byte[preamble.Length + content.Length];
        Buffer.BlockCopy(preamble, 0, result, 0, preamble.Length);
        Buffer.BlockCopy(content, 0, result, preamble.Length, content.Length);
        return result;
    }

    // 原子替换：临时文件同目录 + File.Replace；失败退回 MoveFileEx(REPLACE_EXISTING|WRITE_THROUGH)。
    // 任何分支都不写目标文件本身，失败时删临时文件、原文件保持原样。
    static void AtomicWrite(string target, byte[] payload)
    {
        string dir = Path.GetDirectoryName(target);
        string temp = Path.Combine(dir, ".sidelight-tmp-" + Guid.NewGuid().ToString("N"));
        bool moved = false;
        try
        {
            using (FileStream fs = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                fs.Write(payload, 0, payload.Length);
                fs.Flush(true);
            }
            try
            {
                File.Replace(temp, target, null);
                moved = true;
            }
            catch (Exception ex)
            {
                Log("file replace failed " + ex.GetType().Name + ", trying MoveFileEx");
                if (!MoveFileEx(temp, target, 0x1 | 0x8))
                {
                    int code = Marshal.GetLastWin32Error();
                    throw new IOException("MoveFileEx failed " + code);
                }
                moved = true;
            }
        }
        finally
        {
            if (!moved && File.Exists(temp))
            {
                try { File.Delete(temp); } catch (Exception) { }
            }
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool MoveFileEx(string existingFileName, string newFileName, uint flags);
    // 关窗：先取消关闭，再 await 页面 dirty；"0" 直接关，"1"/unknown 只发一次 close-request。
    static async void OnFormClosing(object sender, FormClosingEventArgs e)
    {
        if (closeConfirmed) return;
        e.Cancel = true;
        if (closePending)
        {
            Log("close ignored pending");
            return;
        }
        closePending = true;
        Log("close requested");
        string dirty = await ReadDirtyAsync();
        if (dirty == "0")
        {
            Log("close dirty=0");
            closeConfirmed = true;
            closePending = false;
            CloseMainForm();
            return;
        }
        Log("close dirty=" + dirty);
        SendCloseRequest();
    }

    static void SendCloseRequest()
    {
        CoreWebView2 core = web == null ? null : web.CoreWebView2;
        if (core == null)
        {
            Log("close-request skipped webview null");
            closePending = false;
            return;
        }
        Dictionary<string, object> msg = new Dictionary<string, object>();
        msg["v"] = 1;
        msg["type"] = "close-request";
        try { core.PostWebMessageAsJson(json.Serialize(msg)); }
        catch (Exception ex)
        {
            Log("close-request failed " + ex.GetType().Name);
            closePending = false;
            return;
        }
        if (closeTimer != null) { closeTimer.Stop(); closeTimer.Dispose(); }
        closeTimer = new System.Windows.Forms.Timer();
        closeTimer.Interval = 5000;
        closeTimer.Tick += delegate
        {
            closeTimer.Stop();
            Log("close-request timeout 5s");
        };
        closeTimer.Start();
    }

    static void CloseMainForm()
    {
        if (mainForm == null) return;
        try
        {
            mainForm.BeginInvoke(new Action(delegate
            {
                closeConfirmed = true;
                mainForm.Close();
            }));
        }
        catch (Exception ex)
        {
            Log("close failed " + ex.GetType().Name);
        }
    }

    static void HandleDraftMessage(CoreWebView2 senderCore, string type, Dictionary<string, object> msg)
    {
        string id = msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : Guid.NewGuid().ToString("N");
        if (type == "close-answer")
        {
            string action = msg.ContainsKey("action") ? Convert.ToString(msg["action"]) : null;
            Log("close-answer action=" + action);
            if (closeTimer != null) { closeTimer.Stop(); closeTimer.Dispose(); closeTimer = null; }
            if (action == "cancel")
            {
                closePending = false;
                return;
            }
            if (action == "workspace-close")
            {
                closeConfirmed = true;
                closePending = false;
                CloseMainForm();
                return;
            }
            if (action == "discard")
            {
                string clearError = ClearDraft();
                if (clearError != null) Log("draft clear failed error=" + clearError);
                closeConfirmed = true;
                closePending = false;
                CloseMainForm();
                return;
            }
            if (action == "save-draft")
            {
                string text = msg.ContainsKey("text") ? Convert.ToString(msg["text"]) : null;
                long bytes = 0;
                long mtime = 0;
                string error = text == null ? "BAD_REQUEST" : WriteDraft(text, out bytes, out mtime);
                if (error == null)
                {
                    closeConfirmed = true;
                    closePending = false;
                    CloseMainForm();
                }
                else
                {
                    closePending = false;
                    Log("close save-draft failed error=" + error);
                    try
                    {
                        MessageBox.Show(mainForm, "草稿写入失败（" + error + "）。\n窗口保持打开，请先「另存为」。", "Sidelight",
                            MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                    catch (Exception) { }
                }
                return;
            }
            closePending = false;
            return;
        }

        if (type == "draft-save")
        {
            string text = msg.ContainsKey("text") ? Convert.ToString(msg["text"]) : null;
            long bytes = 0;
            long mtime = 0;
            string error = text == null ? "BAD_REQUEST" : WriteDraft(text, out bytes, out mtime);
            Dictionary<string, object> reply = new Dictionary<string, object>();
            reply["v"] = 1;
            reply["type"] = "draft-save-result";
            reply["id"] = id;
            reply["ok"] = error == null;
            if (error == null) { reply["bytes"] = bytes; reply["mtime"] = mtime; }
            else { reply["error"] = error; }
            if (senderCore != null) senderCore.PostWebMessageAsJson(json.Serialize(reply));
            return;
        }

        if (type == "draft-clear")
        {
            string error = ClearDraft();
            Dictionary<string, object> reply = new Dictionary<string, object>();
            reply["v"] = 1;
            reply["type"] = "draft-clear-result";
            reply["id"] = id;
            reply["ok"] = error == null;
            if (error != null) reply["error"] = error;
            if (senderCore != null) senderCore.PostWebMessageAsJson(json.Serialize(reply));
            return;
        }
    }

    // 与 src/lib/cache.ts 同一规则。~ 将新版键与旧的清洗名空间隔开。
    static string CacheKey(string fileName)
    {
        string label = CleanCacheName(fileName);
        if (label.Length > 20) label = label.Substring(0, 20);
        ulong hash = 14695981039346656037UL;
        foreach (byte value in Encoding.UTF8.GetBytes(fileName))
            hash = unchecked((hash ^ value) * 1099511628211UL);
        return label + "~" + hash.ToString("x16");
    }

    static string CleanCacheName(string fileName)
    {
        string name = Path.GetFileName(fileName == null ? "" : fileName);
        int dot = name.LastIndexOf('.');
        string body = dot > 0 ? name.Substring(0, dot) : name;
        string cleaned = UnsafeKey.Replace(body, "-");
        cleaned = System.Text.RegularExpressions.Regex.Replace(cleaned, "-{2,}", "-").Trim('-');
        return cleaned.Length == 0 ? "untitled" : cleaned;
    }

    static string OldCacheKey(string fileName, bool truncated)
    {
        string cleaned = CleanCacheName(fileName);
        if (cleaned.Length <= 40) return cleaned;
        if (truncated) return cleaned.Substring(0, 40).TrimEnd('-');
        string head = cleaned.Substring(0, 36).TrimEnd('-');
        return head + "-" + Fnv1a4(cleaned);
    }

    static string Fnv1a4(string value)
    {
        uint hash = 2166136261;
        byte[] bytes = Encoding.UTF8.GetBytes(value);
        for (int index = 0; index < bytes.Length; index++)
        {
            hash ^= bytes[index];
            hash *= 16777619;
        }
        return (hash & 0xFFFF).ToString("x4");
    }

    static string ReadableCachePath(string path)
    {
        if (path == null || File.Exists(path) || currentPath == null) return path;
        try
        {
            string source = Resolve(currentPath);
            string name = Path.GetFileName(source);
            foreach (bool truncated in new bool[] { false, true })
            {
                string key = OldCacheKey(name, truncated);
                string old = Path.Combine(Path.GetDirectoryName(path), key + Path.GetExtension(path));
                if (!File.Exists(old)) continue;
                if (File.Exists(path + ".dismissed")) return null;
                bool found = false;
                foreach (string child in Directory.EnumerateFiles(Path.GetDirectoryName(source)))
                {
                    string other = Path.GetFileName(child);
                    if (other == name) found = true;
                    else if (string.Equals(OldCacheKey(other, false), key, StringComparison.OrdinalIgnoreCase) ||
                             string.Equals(OldCacheKey(other, true), key, StringComparison.OrdinalIgnoreCase)) return null;
                }
                if (found) return old;
            }
        }
        catch { return null; }
        return null;
    }

    static string DraftPath()
    {
        if (currentPath == null) return null;
        string resolved = Resolve(currentPath);
        string dir = Path.GetDirectoryName(resolved);
        string key = CacheKey(Path.GetFileName(resolved));
        return Path.Combine(Path.Combine(Path.Combine(dir, ".sidelight"), "drafts"), key + ".md");
    }

    static string WriteDraft(string text, out long bytes, out long mtime)
    {
        bytes = 0;
        mtime = 0;
        if (currentPath == null) return "NO_PATH";
        if (Encoding.UTF8.GetByteCount(text) > 6 * 1024 * 1024) return "TOO_LARGE";
        string path = DraftPath();
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            byte[] payload = new UTF8Encoding(false).GetBytes(text);
            AtomicWrite(path, payload);
            FileInfo info = new FileInfo(path);
            bytes = info.Length;
            mtime = info.LastWriteTimeUtc.Ticks;
            Log("draft saved file=" + SafeFileName(path) + " bytes=" + payload.Length);
            return null;
        }
        catch (UnauthorizedAccessException) { return "NO_PATH"; }
        catch (IOException) { return "IO"; }
        catch (Exception) { return "IO"; }
    }

    static string ClearDraft()
    {
        if (currentPath == null) return "NO_PATH";
        string path = DraftPath();
        try
        {
            if (File.Exists(path)) File.Delete(path);
            if (ReadableCachePath(path) != null)
                using (File.Open(path + ".dismissed", FileMode.OpenOrCreate, FileAccess.Write)) {}
            Log("draft cleared file=" + SafeFileName(path));
            return null;
        }
        catch (UnauthorizedAccessException) { return "NO_PATH"; }
        catch (IOException) { return "IO"; }
        catch (Exception) { return "IO"; }
    }

    static void HandleDraftRequest(NetworkStream stream, string method, string host)
    {
        if (method != "GET")
        {
            WriteResponse(stream, 405, null, null, false);
            return;
        }
        if (!string.Equals(host, "127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
        {
            Log("draft refused reason=host host=" + host);
            WriteResponse(stream, 403, null, null, false);
            return;
        }
        if (currentPath == null)
        {
            WriteResponse(stream, 404, "application/json; charset=utf-8", BuildErrorJson("NO_DOC"), false);
            return;
        }
        string path = ReadableCachePath(DraftPath());
        if (path == null || !File.Exists(path))
        {
            Dictionary<string, object> none = new Dictionary<string, object>();
            none["v"] = 1;
            none["exists"] = false;
            WriteResponse(stream, 404, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json.Serialize(none)), false);
            return;
        }
        FileInfo info = new FileInfo(path);
        if (info.Length > 6 * 1024 * 1024)
        {
            WriteResponse(stream, 413, "application/json; charset=utf-8", BuildErrorJson("TOO_LARGE"), false);
            return;
        }
        string text;
        try { text = StrictUtf8.GetString(File.ReadAllBytes(path)); }
        catch (DecoderFallbackException)
        {
            WriteResponse(stream, 409, "application/json; charset=utf-8", BuildErrorJson("ENCODING"), false);
            return;
        }
        catch (IOException)
        {
            WriteResponse(stream, 409, "application/json; charset=utf-8", BuildErrorJson("IO"), false);
            return;
        }
        Dictionary<string, object> draft = new Dictionary<string, object>();
        draft["v"] = 1;
        draft["exists"] = true;
        draft["mtime"] = info.LastWriteTimeUtc.Ticks;
        draft["size"] = info.Length;
        draft["text"] = text;
        WriteResponse(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json.Serialize(draft)), false);
    }
    // 批注与草稿共用 CacheKey：<文档目录>/.sidelight/annotations/<key>.json
    static string AnnotationsPath()
    {
        if (currentPath == null) return null;
        string resolved = Resolve(currentPath);
        string dir = Path.GetDirectoryName(resolved);
        string key = CacheKey(Path.GetFileName(resolved));
        return Path.Combine(Path.Combine(Path.Combine(dir, ".sidelight"), "annotations"), key + ".json");
    }

    static string WriteAnnotations(string text, out long bytes, out long mtime)
    {
        bytes = 0;
        mtime = 0;
        if (currentPath == null) return "NO_PATH";
        if (text == null) return "BAD_REQUEST";
        byte[] payload = new UTF8Encoding(false).GetBytes(text);
        if (payload.Length > 512 * 1024) return "TOO_LARGE";
        string path = AnnotationsPath();
        try
        {
            if (File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReadOnly) != 0) return "READONLY";
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            AtomicWrite(path, payload);
            FileInfo info = new FileInfo(path);
            bytes = info.Length;
            mtime = info.LastWriteTimeUtc.Ticks;
            Log("annotations saved file=" + SafeFileName(path) + " bytes=" + payload.Length);
            return null;
        }
        catch (UnauthorizedAccessException) { return "READONLY"; }
        catch (IOException) { return "IO"; }
        catch (Exception) { return "IO"; }
    }

    // GET /__annotations：只认当前文档；没有文件回 404；超过 512 KiB 回 413。
    static void HandleAnnotationsRequest(NetworkStream stream, string method, string host)
    {
        if (method != "GET")
        {
            WriteResponse(stream, 405, null, null, false);
            return;
        }
        if (!string.Equals(host, "127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
        {
            Log("annotations refused reason=host host=" + host);
            WriteResponse(stream, 403, null, null, false);
            return;
        }
        // 没有当前文档或还没有缓存文件时回 200 + 空 v2 store，不回 404：
        // 页面加载时就会请求它，404 会在控制台留下错误并让 smoke 的「0 错误」断言失败。
        Dictionary<string, object> empty = new Dictionary<string, object>();
        empty["v"] = 2;
        empty["annotations"] = new List<object>();
        empty["notes"] = new List<object>();
        byte[] emptyBody = Encoding.UTF8.GetBytes(json.Serialize(empty));
        if (currentPath == null)
        {
            WriteResponse(stream, 200, "application/json; charset=utf-8", emptyBody, false);
            return;
        }
        string path = ReadableCachePath(AnnotationsPath());
        if (path == null || !File.Exists(path))
        {
            WriteResponse(stream, 200, "application/json; charset=utf-8", emptyBody, false);
            return;
        }
        FileInfo info = new FileInfo(path);
        if (info.Length > 512 * 1024)
        {
            WriteResponse(stream, 413, "application/json; charset=utf-8", BuildErrorJson("TOO_LARGE"), false);
            return;
        }
        string text;
        try { text = StrictUtf8.GetString(File.ReadAllBytes(path)); }
        catch (DecoderFallbackException)
        {
            WriteResponse(stream, 409, "application/json; charset=utf-8", BuildErrorJson("ENCODING"), false);
            return;
        }
        catch (IOException)
        {
            WriteResponse(stream, 409, "application/json; charset=utf-8", BuildErrorJson("IO"), false);
            return;
        }
        Dictionary<string, object> body = new Dictionary<string, object>();
        body["v"] = 1;
        body["exists"] = true;
        body["mtime"] = info.LastWriteTimeUtc.Ticks;
        body["size"] = info.Length;
        body["text"] = text;
        WriteResponse(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json.Serialize(body)), false);
    }

    static void HandleAnnotationsMessage(CoreWebView2 senderCore, Dictionary<string, object> msg)
    {
        string id = msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : Guid.NewGuid().ToString("N");
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["v"] = 1;
        reply["type"] = "annotations-save-result";
        reply["id"] = id;
        if (msg.ContainsKey("path") || msg.ContainsKey("fileName") || msg.ContainsKey("file"))
        {
            Log("annotations rejected error=BAD_REQUEST");
            reply["ok"] = false;
            reply["error"] = "BAD_REQUEST";
        }
        else
        {
            string text = msg.ContainsKey("text") ? Convert.ToString(msg["text"]) : null;
            long bytes = 0;
            long mtime = 0;
            string error = text == null ? "BAD_REQUEST" : WriteAnnotations(text, out bytes, out mtime);
            reply["ok"] = error == null;
            if (error == null) { reply["bytes"] = bytes; reply["mtime"] = mtime; }
            else reply["error"] = error;
        }
        if (senderCore != null) senderCore.PostWebMessageAsJson(json.Serialize(reply));
    }

    static void ReplyRecent(CoreWebView2 senderCore, string type, string id, bool ok, string error)
    {
        Dictionary<string, object> reply = new Dictionary<string, object>();
        reply["v"] = 1;
        reply["type"] = type + "-result";
        reply["id"] = id;
        reply["ok"] = ok;
        if (error != null) reply["error"] = error;
        if (senderCore != null) senderCore.PostWebMessageAsJson(json.Serialize(reply));
    }

    static void HandleRecentMessage(CoreWebView2 senderCore, string type, Dictionary<string, object> msg)
    {
        string id = msg.ContainsKey("id") ? Convert.ToString(msg["id"]) : Guid.NewGuid().ToString("N");
        if (msg.ContainsKey("path") || msg.ContainsKey("fileName") || msg.ContainsKey("file"))
        {
            Log("recent rejected error=BAD_REQUEST");
            ReplyRecent(senderCore, type, id, false, "BAD_REQUEST");
            return;
        }
        if (stateDir == null)
        {
            ReplyRecent(senderCore, type, id, false, "NO_STATE_DIR");
            return;
        }
        if (type == "open-recent")
        {
            long seq = msg.ContainsKey("seq") ? Convert.ToInt64(msg["seq"]) : -1;
            RecentItem item = recentItems.Find(delegate(RecentItem candidate) { return candidate.Id == id; });
            if (item == null || item.Seq != seq)
            {
                ReplyRecent(senderCore, type, id, false, "STALE");
                return;
            }
            HandleOpenRecent(senderCore, id, item.Path);
            return;
        }
        if (type == "recent-remove")
        {
            long seq = msg.ContainsKey("seq") ? Convert.ToInt64(msg["seq"]) : -1;
            RecentItem item = recentItems.Find(delegate(RecentItem candidate) { return candidate.Id == id; });
            if (item == null || item.Seq != seq)
            {
                ReplyRecent(senderCore, type, id, false, "STALE");
                return;
            }
            recentItems.Remove(item);
            string error = SaveRecent();
            ReplyRecent(senderCore, type, id, error == null, error);
            return;
        }
        if (type == "recent-clear")
        {
            recentSnapshot = new List<RecentItem>(recentItems);
            List<RecentItem> previous = new List<RecentItem>(recentItems);
            recentItems.Clear();
            string error = SaveRecent();
            if (error != null) recentItems = previous;
            ReplyRecent(senderCore, type, id, error == null, error);
            return;
        }
        if (type == "recent-restore")
        {
            if (recentSnapshot == null)
            {
                ReplyRecent(senderCore, type, id, false, "STALE");
                return;
            }
            recentItems = new List<RecentItem>(recentSnapshot);
            recentSnapshot = null;
            string error = SaveRecent();
            ReplyRecent(senderCore, type, id, error == null, error);
            return;
        }
        ReplyRecent(senderCore, type, id, false, "BAD_REQUEST");
    }

    static async void HandleOpenRecent(CoreWebView2 senderCore, string id, string path)
    {
        string error = await OpenByPath(path, "recent");
        ReplyRecent(senderCore, "open-recent", id, error == null, error);
    }

    // argv / 单实例转发 / 最近打开共用：脏确认 → 读元数据 → 注入 → 记录。
    static async Task<string> OpenByPath(string path, string source)
    {
        return await OpenByPath(path, source, true);
    }

    static async Task<string> OpenByPath(string path, string source, bool inject)
    {
        if (string.IsNullOrEmpty(path) || !File.Exists(path))
        {
            Log("open failed source=" + source + " reason=missing file=" + LogPath(path));
            return "FILE_GONE";
        }
        DocMeta meta = null;
        try { meta = ReadDocMeta(path); }
        catch (DocException ex)
        {
            Log("open failed source=" + source + " file=" + LogPath(path) + " error=" + ex.Code);
            return ex.Code;
        }
        catch (Exception)
        {
            Log("open failed source=" + source + " file=" + LogPath(path) + " error=IO");
            return "IO";
        }
        string dirty = await ReadDirtyAsync();
        if (dirty != "0")
        {
            Log("open dirty=" + dirty + " source=" + source + " file=" + LogPath(path));
            DialogResult answer = MessageBox.Show(
                "当前文档有未保存的改动。打开 " + Path.GetFileName(path) + " 会替换它。",
                "Sidelight",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes)
            {
                Log("open cancelled source=" + source + " file=" + LogPath(path));
                return "CANCELLED";
            }
        }
        SetCurrentDoc(path);
        if (currentDocErrorCode != null) return currentDocErrorCode;
        if (!inject)
        {
            // argv：正文已由 document-created 脚本注入过，这里只统一元数据与最近记录，避免多一次 reload。
            RecordOpen(path);
            Log("open applied source=" + source + " file=" + LogPath(path));
            return null;
        }
        try
        {
            string script = BuildApplyScript(meta.Text, Path.GetFileName(path), false);
            Task exec = web.CoreWebView2.ExecuteScriptAsync(script);
            exec.ContinueWith(delegate(Task prev)
            {
                if (prev.IsFaulted) Log("open exec failed " + prev.Exception.GetBaseException().Message);
            });
            RecordOpen(path);
            Log("open applied source=" + source + " file=" + LogPath(path));
            return null;
        }
        catch (Exception ex)
        {
            Log("open failed source=" + source + " " + ex.GetType().Name);
            return "IO";
        }
    }
    static void WriteResponse(NetworkStream stream, int status, string mime, byte[] body, bool headOnly)
    {
        string reason = "Error";
        if (status == 200) reason = "OK";
        else if (status == 400) reason = "Bad Request";
        else if (status == 403) reason = "Forbidden";
        else if (status == 404) reason = "Not Found";
        else if (status == 405) reason = "Method Not Allowed";
        StringBuilder sb = new StringBuilder();
        sb.Append("HTTP/1.1 " + status + " " + reason + "\r\n");
        if (mime != null) sb.Append("Content-Type: " + mime + "\r\n");
        sb.Append("Content-Length: " + (body == null ? 0 : body.Length) + "\r\n");
        sb.Append("Connection: close\r\n");
        sb.Append("Cache-Control: no-store\r\n");
        sb.Append("\r\n");
        byte[] head = Encoding.ASCII.GetBytes(sb.ToString());
        stream.Write(head, 0, head.Length);
        if (!headOnly && body != null && body.Length > 0) stream.Write(body, 0, body.Length);
        stream.Flush();
    }
    static string TryDataDir(string dir)
    {
        string probe = null;
        try
        {
            Directory.CreateDirectory(dir);
            probe = Path.Combine(dir, ".probe-" + Guid.NewGuid().ToString("N"));
            File.WriteAllText(probe, "ok");
            return dir;
        }
        catch (Exception ex)
        {
            Log("data dir candidate failed name=" + LogPath(dir));
            return null;
        }
        finally
        {
            if (probe != null)
            {
                try { File.Delete(probe); } catch { }
            }
        }
    }

    // 顺序：%LOCALAPPDATA% → %TEMP% → exe 同级（便携）。全失败返回 null，由调用方给错误窗。
    static string ResolveUserDataDir()
    {
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string temp = Path.GetTempPath();
        string[] candidates = new string[]
        {
            Path.Combine(Path.Combine(appData, "Sidelight"), "WebView2"),
            Path.Combine(Path.Combine(temp, "Sidelight"), "WebView2"),
            Path.Combine(baseDir, "webview2-data")
        };
        for (int i = 0; i < candidates.Length; i++)
        {
            string ok = TryDataDir(candidates[i]);
            if (ok != null)
            {
                string kind = i == 0 ? "localappdata" : (i == 1 ? "temp" : "portable");
                portableDataDir = i == 2;
                Log("data dir kind=" + kind);
                return ok;
            }
        }
        Log("data dir FAILED tried=" + string.Join(" | ", candidates));
        return null;
    }

    static string SafeFileName(string path)
    {
        try
        {
            string name = Path.GetFileName(path);
            if (!string.IsNullOrEmpty(name)) return name;
        }
        catch { }
        int cut = path.LastIndexOfAny(new char[] { '\\', '/' });
        return cut >= 0 && cut + 1 < path.Length ? path.Substring(cut + 1) : path;
    }

    // 启动前置失败：不显示主窗，直接进错误窗。关闭或 8 s 看门狗到点都 exit 1。
    static void RunErrorForm(string message)
    {
        Log("error form: " + message);
        Form error = new Form();
        error.Text = "Sidelight 启动失败";
        error.Width = 640;
        error.Height = 260;
        error.StartPosition = FormStartPosition.CenterScreen;
        Label label = new Label();
        label.Text = message;
        label.Dock = DockStyle.Fill;
        label.Padding = new Padding(16);
        error.Controls.Add(label);
        System.Windows.Forms.Timer watchdog = new System.Windows.Forms.Timer();
        watchdog.Interval = 8000;
        watchdog.Tick += delegate
        {
            Log("error form watchdog fired");
            watchdog.Stop();
            error.Close();
        };
        error.Shown += delegate { watchdog.Start(); };
        error.FormClosed += delegate { watchdog.Stop(); Log("error form closed"); };
        Application.Run(error);
        Log("exit code 1 (error form)");
        Environment.Exit(1);
    }
    static async void InitWebView(string www, string dataDir)
    {
        try
        {

            CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, dataDir, null);
            await web.EnsureCoreWebView2Async(env);
            Log("controller ready runtime=" + env.BrowserVersionString);

            CoreWebView2 core = web.CoreWebView2;
            try
            {
                string dlDir = Environment.GetEnvironmentVariable("SIDELIGHT_DOWNLOAD_DIR");
                if (string.IsNullOrEmpty(dlDir)) dlDir = ResolveDownloadDir();
                core.Profile.DefaultDownloadFolderPath = dlDir;
                Log("default download dir set");
            }
            catch (Exception ex)
            {
                Log("default download dir failed");
            }
            core.PermissionRequested += OnPermissionRequested;
            core.DownloadStarting += OnDownloadStarting;
            core.WebMessageReceived += OnWebMessageReceived;
            core.NavigationStarting += OnNavigationStarting;
            core.NavigationCompleted += OnNavigationCompleted;
            // WebView2 默认吞掉 Ctrl+P/F/K 等浏览器加速键，页面收不到 keydown。
            // 关掉它，快捷键交回页面；DevTools/下载/导航相关设置不动。
            try
            {
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                Log("browser accelerator keys disabled");
            }
            catch (Exception)
            {
                Log("browser accelerator keys setting failed");
            }
            // WebView2 自带的 Ctrl+滚轮缩放与应用内「整页缩放」会成双轨：关掉原生那条。
            try
            {
                core.Settings.IsZoomControlEnabled = false;
                Log("native zoom control disabled");
            }
            catch (Exception)
            {
                Log("native zoom control setting failed");
            }
            // 页面里的 document.requestFullscreen 只让 WebView2 报告状态，窗口进出全屏由宿主做
            core.ContainsFullScreenElementChanged += OnContainsFullScreenElementChanged;
            core.ProcessFailed += delegate(object s, CoreWebView2ProcessFailedEventArgs e)
            {
                Log("process failed " + e.ProcessFailedKind);
            };




            if (pendingFile != null && File.Exists(pendingFile))
            {
                string script = BuildApplyScript(File.ReadAllText(pendingFile, Encoding.UTF8), Path.GetFileName(pendingFile), true);
                scriptId = await core.AddScriptToExecuteOnDocumentCreatedAsync(script);
                Log("argv script added id=" + scriptId);
            }
            else if (pendingFile != null)
            {
                string reason = pendingFile.Length >= 240 ? "too-long" : "missing";
                Log("open failed file=" + LogPath(pendingFile) + " reason=" + reason);
                form.Text = "Sidelight — 打不开：" + SafeFileName(pendingFile);
            }

            string appUrl = "http://127.0.0.1:" + port + "/index.html";
            core.Navigate(appUrl);
            Log("navigate " + appUrl);
        }
        catch (Exception ex)
        {
            Log("INIT-FAIL " + ex.ToString());
            fatalInitError = "Sidelight 启动失败：无法创建 WebView2 环境。" + ex.Message + " 日志：" + logPath;
            try { form.Close(); } catch { }
        }
    }

    // 页面按 F11 → requestFullscreen/exitFullscreen：只切窗口边框与状态，不碰页面内容。
    // 事件可能在 WebView2 的线程上送达，统一切回 UI 线程再动 Form。
    static void OnContainsFullScreenElementChanged(object sender, object args)
    {
        try
        {
            CoreWebView2 core = web.CoreWebView2;
            bool full = core != null && core.ContainsFullScreenElement;
            if (form.IsHandleCreated && form.InvokeRequired)
            {
                form.BeginInvoke(new Action(delegate { ApplyHostFullScreen(full); }));
                return;
            }
            ApplyHostFullScreen(full);
        }
        catch (Exception ex)
        {
            Log("fullscreen toggle failed: " + ex.Message);
        }
    }

    static void ApplyHostFullScreen(bool full)
    {
        if (full == hostFullScreen) return;
        hostFullScreen = full;
        if (full)
        {
            savedWindowState = form.WindowState;
            savedWindowBounds = form.WindowState == FormWindowState.Normal ? form.Bounds : form.RestoreBounds;
            form.FormBorderStyle = FormBorderStyle.None;
            form.WindowState = FormWindowState.Maximized;
        }
        else
        {
            form.FormBorderStyle = FormBorderStyle.Sizable;
            form.WindowState = FormWindowState.Normal;
            if (savedWindowBounds.Width > 0 && savedWindowBounds.Height > 0) form.Bounds = savedWindowBounds;
            form.WindowState = savedWindowState;
        }
        Log("host fullscreen " + (full ? "on" : "off"));
    }

    static void OnPermissionRequested(object sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        Log("permission " + e.PermissionKind + " " + e.Uri);
        if (e.PermissionKind == CoreWebView2PermissionKind.FileReadWrite)
        {
            e.State = CoreWebView2PermissionState.Allow;
        }
        // 设置里的「读取本机字体…」需要 Local Fonts 权限。只对本应用的回环页面放行，
        // 不把用户字体列表交给别的来源。
        else if (e.PermissionKind == CoreWebView2PermissionKind.LocalFonts && IsOwnAppOrigin(e.Uri))
        {
            e.State = CoreWebView2PermissionState.Allow;
        }
    }

    static bool IsOwnAppOrigin(string url)
    {
        Uri uri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) return false;
        return uri.Scheme == Uri.UriSchemeHttp && uri.Host == "127.0.0.1" && uri.Port == port;
    }

    static string lastDownloadDir;

    static string ResolveDownloadDir()
    {
        if (!string.IsNullOrEmpty(lastDownloadDir) && Directory.Exists(lastDownloadDir)) return lastDownloadDir;
        try
        {
            string downloads = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            if (Directory.Exists(downloads)) return downloads;
        }
        catch (Exception) { }
        return baseDir;
    }

    // 下载落点：测试用 SIDELIGHT_DOWNLOAD_DIR 指定目录；否则同步弹 SaveFileDialog（UI/STA 线程）。
    // 两条分支都必须 Handled = true，否则 WebView2 会再弹它自己的下载 UI。
    // 文件名取 GetFileName(SuggestedFileName)，避免页面给的名字带路径越界。
    static void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        try
        {
            // SDK 1.0.4314.35 的 DownloadStarting 没有 SuggestedFileName；默认 ResultFilePath
            // 就是「下载目录 + 建议文件名」，取它的 basename 同样能防路径越界。
            string suggested = e.ResultFilePath;
            string name = string.IsNullOrEmpty(suggested) ? "download.bin" : Path.GetFileName(suggested);
            if (string.IsNullOrEmpty(name)) name = "download.bin";

            string dir = Environment.GetEnvironmentVariable("SIDELIGHT_DOWNLOAD_DIR");
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
                lastDownloadDir = dir;
                e.ResultFilePath = Path.Combine(dir, name);
                e.Handled = true;
                Log("download starting name=" + name + " result=" + LogPath(e.ResultFilePath) + " handled=true mode=env");
                try
                {
                    CoreWebView2DownloadOperation op = e.DownloadOperation;
                    op.StateChanged += delegate(object s2, object e2)
                    {
                        Log("download state=" + op.State + " reason=" + op.InterruptReason + " bytes=" + op.BytesReceived + " path=" + LogPath(op.ResultFilePath));
                    };
                }
                catch (Exception ex2)
                {
                    Log("download state hook failed " + ex2.GetType().Name);
                }
                return;
            }

            using (SaveFileDialog dialog = new SaveFileDialog())
            {
                dialog.FileName = name;
                dialog.InitialDirectory = ResolveDownloadDir();
                dialog.OverwritePrompt = true;
                DialogResult answer = dialog.ShowDialog(form);
                if (answer != DialogResult.OK)
                {
                    e.Handled = true;
                    e.Cancel = true;
                    Log("download cancelled name=" + name + " handled=true");
                    return;
                }
                lastDownloadDir = Path.GetDirectoryName(dialog.FileName);
                e.ResultFilePath = dialog.FileName;
                e.Handled = true;
                Log("download starting name=" + name + " result=" + LogPath(dialog.FileName) + " handled=true mode=dialog");
            }
        }
        catch (Exception ex)
        {
            Log("download failed " + ex.Message);
            try { e.Handled = true; e.Cancel = true; } catch (Exception) { }
        }
    }

    static void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
    {
        navReady = false;
        Log("navigation starting " + e.Uri);
    }

    static void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        Log("nav completed success=" + e.IsSuccess + " status=" + e.WebErrorStatus);
        if (!e.IsSuccess)
        {
            if (forwardQueue.Count > 0) Log("forward deferred count=" + forwardQueue.Count);
            return;
        }
        navReady = true;
        if (!argvOpened && pendingFile != null)
        {
            argvOpened = true;
            ApplyArgvOpenAsync(pendingFile);
        }
        if (forwardQueue.Count == 0) return;
        // 只应用最后一个路径：reload 期间连续转发时，用户想要的是最后那一份。
        string next = null;
        while (forwardQueue.Count > 0) next = forwardQueue.Dequeue();
        Log("forward drained file=" + LogPath(next));
        ApplyForwardAsync(next);
    }

    // argv 的正文已由 document-created 脚本先注入；导航完成后统一走 OpenByPath，
    // 复用同一套元数据/注入/RecordOpen，保证最近列表与日志都有 source=argv。
    static async void ApplyArgvOpenAsync(string path)
    {
        string error = await OpenByPath(path, "argv", false);
        if (error != null && error != "CANCELLED") Log("argv open failed error=" + error + " file=" + LogPath(path));
    }
    // 只在首个顶层导航注入一次；重载后靠 sessionStorage 守卫直接返回，避免无限重载。
    static string BuildApplyScript(string text, string name, bool oneShotGuard)
    {
        string b64text = Convert.ToBase64String(Encoding.UTF8.GetBytes(text));
        string b64name = Convert.ToBase64String(Encoding.UTF8.GetBytes(name));
        StringBuilder sb = new StringBuilder();
        sb.Append("(function(){try{");
        if (oneShotGuard)
        {
            sb.Append("if(sessionStorage.getItem('sl:argv-done')==='1'){return;}");
            sb.Append("var n=parseInt(sessionStorage.getItem('sl:argv-runs')||'0',10)+1;");
            sb.Append("sessionStorage.setItem('sl:argv-runs',String(n));");
        }
        sb.Append("function dec(b){var s=atob(b);var a=new Uint8Array(s.length);");
        sb.Append("for(var i=0;i<s.length;i++){a[i]=s.charCodeAt(i);}return new TextDecoder('utf-8').decode(a);}");
        sb.Append("localStorage.setItem('");
        sb.Append(DOC_KEY);
        sb.Append("',JSON.stringify({text:dec('");
        sb.Append(b64text);
        sb.Append("'),name:dec('");
        sb.Append(b64name);
        sb.Append("'),savedAt:0,readOnly:true}));");
        if (oneShotGuard) sb.Append("sessionStorage.setItem('sl:argv-done','1');");
        sb.Append("location.reload();");
        sb.Append("}catch(e){}})();");
        return sb.ToString();
    }

    static void EnqueueForward(string path)
    {
        if (form == null || form.IsDisposed) return;
        try
        {
            form.BeginInvoke((MethodInvoker)delegate { EnqueueForwardOnUi(path); });
        }
        catch (Exception ex)
        {
            Log("forward failed enqueue " + ex.Message);
        }
    }

    static void EnqueueForwardOnUi(string path)
    {
        if (string.IsNullOrEmpty(path) || !File.Exists(path)) { Log("forward ignored file=" + LogPath(path)); return; }
        if (!navReady)
        {
            if (forwardQueue.Contains(path)) { Log("forward duplicate queued file=" + LogPath(path)); return; }
            forwardQueue.Enqueue(path);
            Log("forward queued file=" + LogPath(path));
            return;
        }
        ApplyForwardAsync(path);
    }

    // 页面的 __slState 由前端挂载后才存在；导航完成到 React 挂载之间有一个小窗口。
    static async Task<string> ReadDirtyAsync()
    {
        CoreWebView2 core = web == null ? null : web.CoreWebView2;
        if (core == null) { Log("forward dirty=unknown webview null"); return "unknown"; }
        for (int i = 0; i < 30; i++)
        {
            try
            {
                string type = await core.ExecuteScriptAsync("typeof window.__slState");
                if (type == "\"object\"") break;
            }
            catch (Exception)
            {
                // 页面还没加载完时会抛，继续等。
            }
            await Task.Delay(100);
        }
        try
        {
            string raw = await core.ExecuteScriptAsync("(window.__slState===undefined?-1:(window.__slState.dirty?1:0))");
            if (raw == "1") return "1";
            if (raw == "0") return "0";
            Log("forward dirty=unknown raw=" + raw);
            return "unknown";
        }
        catch (Exception ex)
        {
            Log("forward dirty=unknown " + ex.Message);
            return "unknown";
        }
    }

    #pragma warning disable 4014
    static async void ApplyForwardAsync(string path)
    {
        string error = await OpenByPath(path, "forward");
        if (error != null && error != "CANCELLED") Log("forward failed error=" + error + " file=" + LogPath(path));
    }
    static void RestoreAndForeground()
    {
        try
        {
            if (form == null) return;
            form.BeginInvoke((Action)delegate
            {
                try
                {
                    if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
                    form.Show();
                    form.Activate();
                    ShowWindow(form.Handle, SW_RESTORE);
                    SetForegroundWindow(form.Handle);
                }
                catch (Exception ex) { Log("restore error " + ex.Message); }
            });
        }
        catch (Exception ex) { Log("restore invoke error " + ex.Message); }
    }

    const int SW_RESTORE = 9;
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);

    static void StartPipeServer()
    {
        Thread thread = new Thread(delegate()
        {
            while (true)
            {
                try
                {
                    using (NamedPipeServerStream server = new NamedPipeServerStream(
                        PIPE_NAME, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.None))
                    {
                        server.WaitForConnection();
                        StreamReader reader = new StreamReader(server, new UTF8Encoding(false));
                        string line = reader.ReadLine();
                        if (line != null)
                        {
                            string path = Encoding.UTF8.GetString(Convert.FromBase64String(line.Trim()));
                            RestoreAndForeground();
                            if (path.Length > 0)
                            {
                                Log("pipe received file=" + LogPath(path));
                                EnqueueForward(path);
                            }
                            else
                            {
                                Log("pipe received empty payload (restore only)");
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    Log("pipe error " + ex.Message);
                    Thread.Sleep(500);
                }
            }
        });
        thread.IsBackground = true;
        thread.Start();
        Log("pipe server started");
    }

    static void Forward(string path)
    {
        string payload = path == null ? "" : path;
        try
        {
            for (int i = 0; i < 50; i++)
            {
                try
                {
                    using (NamedPipeClientStream client = new NamedPipeClientStream(".", PIPE_NAME, PipeDirection.Out))
                    {
                        client.Connect(100);
                        StreamWriter writer = new StreamWriter(client, new UTF8Encoding(false));
                        writer.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(payload)));
                        writer.Flush();
                        Log("pipe sent bytes=" + payload.Length);
                        return;
                    }
                }
                catch (TimeoutException) { Thread.Sleep(100); }
                catch (IOException) { Thread.Sleep(100); }
            }
            Log("pipe connect gave up");
        }
        catch (Exception ex)
        {
            Log("forward failed " + ex.Message);
        }
    }

#pragma warning restore 4014
    static void Log(string message)
    {
        try
        {
            if (File.Exists(logPath) && new FileInfo(logPath).Length > 1024 * 1024)
            {
                string rotated = logPath + ".1";
                try { if (File.Exists(rotated)) File.Delete(rotated); File.Move(logPath, rotated); }
                catch (Exception) { }
            }
            File.AppendAllText(logPath, DateTime.Now.ToString("HH:mm:ss.fff") + " " + message + "\r\n", Encoding.UTF8);
        }
        catch
        {
            // 日志失败不影响宿主。
        }
    }

    // 日志只记 basename：完整路径会泄露用户名与目录结构。
    static string LogPath(string path)
    {
        if (string.IsNullOrEmpty(path)) return path;
        string name = Path.GetFileName(path);
        return string.IsNullOrEmpty(name) ? "<dir>" : name;
    }

    static void MigrateLog()
    {
        try
        {
            string marker = logPath + ".migrated";
            if (File.Exists(marker) || !File.Exists(logPath)) return;
            string bad = logPath + ".bad";
            try
            {
                if (File.Exists(bad)) File.Delete(bad);
                File.Move(logPath, bad);
            }
            catch (Exception)
            {
                try { File.Delete(logPath); } catch (Exception) { }
            }
            File.WriteAllText(marker, DateTime.UtcNow.Ticks.ToString());
            Log("log migrated");
        }
        catch (Exception) { }
    }

    static void InitState()
    {
        stateDir = ResolveStateDir(out stateKind);
        if (stateDir == null)
        {
            Log("state dir kind=none");
            return;
        }
        Log("state dir kind=" + stateKind);
        recentPath = Path.Combine(stateDir, "recent.json");
        LoadRecent();
        workspacesPath = Path.Combine(stateDir, "workspaces.json");
        LoadWorkspaces();
    }

    static string ResolveStateDir(out string kind)
    {
        kind = "none";
        string overrideDir = Environment.GetEnvironmentVariable("SIDELIGHT_STATE_DIR");
        if (!string.IsNullOrEmpty(overrideDir))
        {
            kind = Environment.GetEnvironmentVariable("SIDELIGHT_STATE_KIND");
            if (string.IsNullOrEmpty(kind)) kind = "temp";
            if (TryWritable(overrideDir)) return overrideDir;
            return null;
        }
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (!string.IsNullOrEmpty(local))
        {
            string dir = Path.Combine(local, "Sidelight");
            if (TryWritable(dir)) { kind = "localappdata"; return dir; }
        }
        string portable = Path.Combine(baseDir, "state");
        if (TryWritable(portable)) { kind = "portable"; return portable; }
        string temp = Environment.GetEnvironmentVariable("TEMP");
        if (!string.IsNullOrEmpty(temp))
        {
            string dir = Path.Combine(temp, "Sidelight");
            if (TryWritable(dir)) { kind = "temp"; return dir; }
        }
        return null;
    }

    static bool TryWritable(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            string probe = Path.Combine(dir, ".write-probe-" + Guid.NewGuid().ToString("N"));
            File.WriteAllText(probe, "1");
            File.Delete(probe);
            return true;
        }
        catch (Exception) { return false; }
    }

    static string NormalizePath(string path)
    {
        string full = Path.GetFullPath(path);
        if (full.StartsWith(@"\\?\", StringComparison.Ordinal)) full = full.Substring(4);
        return full;
    }

    static string IdFor(string normalized)
    {
        SHA256 sha = SHA256.Create();
        byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(normalized.ToLowerInvariant()));
        StringBuilder sb = new StringBuilder();
        for (int index = 0; index < 8; index++) sb.Append(hash[index].ToString("x2"));
        return sb.ToString();
    }

    static string Str(Dictionary<string, object> dict, string key)
    {
        return dict.ContainsKey(key) && dict[key] != null ? Convert.ToString(dict[key]) : "";
    }

    static long Long(Dictionary<string, object> dict, string key)
    {
        try { return dict.ContainsKey(key) && dict[key] != null ? Convert.ToInt64(dict[key]) : 0; }
        catch (Exception) { return 0; }
    }

    static void LoadRecent()
    {
        recentItems = new List<RecentItem>();
        recentSeq = 0;
        if (recentPath == null || !File.Exists(recentPath)) return;
        try
        {
            string raw = File.ReadAllText(recentPath, Encoding.UTF8);
            Dictionary<string, object> root = json.Deserialize<Dictionary<string, object>>(raw);
            if (root == null) throw new InvalidOperationException("empty");
            recentSeq = Long(root, "seq");
            System.Collections.IList items = root.ContainsKey("items") ? root["items"] as System.Collections.IList : null;
            if (items != null)
            {
                foreach (object entry in items)
                {
                    Dictionary<string, object> dict = entry as Dictionary<string, object>;
                    if (dict == null) continue;
                    string path = Str(dict, "path");
                    if (string.IsNullOrEmpty(path)) continue;
                    RecentItem item = new RecentItem();
                    item.Id = Str(dict, "id");
                    item.Path = NormalizePath(path);
                    item.Name = Str(dict, "name");
                    item.Dir = Str(dict, "dir");
                    item.Seq = Long(dict, "seq");
                    item.OpenedAt = Long(dict, "openedAt");
                    item.Size = Long(dict, "size");
                    item.Mtime = Long(dict, "mtime");
                    recentItems.Add(item);
                }
            }
            Log("recent loaded count=" + recentItems.Count);
        }
        catch (Exception)
        {
            try
            {
                string bad = recentPath + ".bad-" + DateTime.UtcNow.Ticks;
                File.Move(recentPath, bad);
                Log("recent corrupt file=recent.json backup=" + LogPath(bad));
            }
            catch (Exception)
            {
                try { File.Delete(recentPath); } catch (Exception) { }
                Log("recent corrupt file=recent.json deleted=true");
            }
            recentItems = new List<RecentItem>();
            recentSeq = 0;
        }
    }

    static string SaveRecent()
    {
        if (recentPath == null) return "NO_STATE_DIR";
        try
        {
            Dictionary<string, object> root = new Dictionary<string, object>();
            root["v"] = 1;
            root["seq"] = recentSeq;
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            foreach (RecentItem item in recentItems)
            {
                Dictionary<string, object> dict = new Dictionary<string, object>();
                dict["id"] = item.Id;
                dict["path"] = item.Path;
                dict["name"] = item.Name;
                dict["dir"] = item.Dir;
                dict["seq"] = item.Seq;
                dict["openedAt"] = item.OpenedAt;
                dict["size"] = item.Size;
                dict["mtime"] = item.Mtime;
                list.Add(dict);
            }
            root["items"] = list;
            AtomicWrite(recentPath, new UTF8Encoding(false).GetBytes(json.Serialize(root)));
            return null;
        }
        catch (Exception ex)
        {
            Log("recent write failed " + ex.GetType().Name);
            return "IO";
        }
    }

    // 只在主实例、打开成功后调用：记录最近 8 篇，同路径去重并置顶。
    static void RecordOpen(string path)
    {
        if (stateDir == null || string.IsNullOrEmpty(path)) return;
        try
        {
            string normalized = NormalizePath(path);
            recentItems.RemoveAll(delegate(RecentItem item) { return string.Equals(item.Path, normalized, StringComparison.OrdinalIgnoreCase); });
            recentSeq += 1;
            RecentItem entry = new RecentItem();
            entry.Id = IdFor(normalized);
            entry.Path = normalized;
            entry.Name = Path.GetFileName(normalized);
            entry.OpenedAt = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            entry.Seq = recentSeq;
            try
            {
                FileInfo info = new FileInfo(normalized);
                entry.Size = info.Exists ? info.Length : 0;
                entry.Mtime = info.Exists ? info.LastWriteTimeUtc.Ticks : 0;
            }
            catch (Exception) { }
            recentItems.Insert(0, entry);
            while (recentItems.Count > 8) recentItems.RemoveAt(recentItems.Count - 1);
            recentLastError = SaveRecent();
        }
        catch (Exception ex)
        {
            Log("recent record failed " + ex.GetType().Name);
        }
    }

    static string DirOf(string path, int take)
    {
        List<string> parts = new List<string>();
        string dir;
        try { dir = Path.GetDirectoryName(path); } catch (Exception) { return ""; }
        while (!string.IsNullOrEmpty(dir) && parts.Count < take)
        {
            string name = Path.GetFileName(dir);
            if (string.IsNullOrEmpty(name)) break;
            parts.Insert(0, name);
            DirectoryInfo parent = Directory.GetParent(dir);
            if (parent == null) break;
            dir = parent.FullName;
        }
        return string.Join("/", parts.ToArray());
    }

    // 响应里 dir 用 / 分隔、无盘符；同名同目录时扩到更多段。
    static List<Dictionary<string, object>> BuildRecentView()
    {
        Dictionary<string, int> depth = new Dictionary<string, int>();
        foreach (RecentItem item in recentItems) depth[item.Id] = 1;
        for (int round = 0; round < 8; round++)
        {
            Dictionary<string, string> dirs = new Dictionary<string, string>();
            Dictionary<string, List<RecentItem>> groups = new Dictionary<string, List<RecentItem>>();
            foreach (RecentItem item in recentItems)
            {
                string dir = DirOf(item.Path, depth[item.Id]);
                dirs[item.Id] = dir;
                string key = item.Name.ToLowerInvariant() + "|" + dir.ToLowerInvariant();
                if (!groups.ContainsKey(key)) groups[key] = new List<RecentItem>();
                groups[key].Add(item);
            }
            bool changed = false;
            foreach (KeyValuePair<string, List<RecentItem>> group in groups)
            {
                if (group.Value.Count < 2) continue;
                foreach (RecentItem item in group.Value)
                {
                    if (depth[item.Id] >= 8) continue;
                    depth[item.Id] += 1;
                    changed = true;
                }
            }
            if (!changed) break;
        }
        List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
        foreach (RecentItem item in recentItems)
        {
            Dictionary<string, object> dict = new Dictionary<string, object>();
            dict["id"] = item.Id;
            dict["seq"] = item.Seq;
            dict["name"] = item.Name;
            dict["dir"] = DirOf(item.Path, depth[item.Id]);
            list.Add(dict);
        }
        return list;
    }

    static void HandleRecentRequest(NetworkStream stream, string method, string host)
    {
        if (method != "GET")
        {
            WriteResponse(stream, 405, null, null, false);
            return;
        }
        if (!string.Equals(host, "127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
        {
            Log("recent refused reason=host");
            WriteResponse(stream, 403, null, null, false);
            return;
        }
        Dictionary<string, object> body = new Dictionary<string, object>();
        body["v"] = 1;
        if (stateDir == null)
        {
            body["state"] = "disabled";
            body["items"] = new List<Dictionary<string, object>>();
            body["reason"] = "NO_STATE_DIR";
        }
        else
        {
            body["state"] = stateKind == "temp" ? "volatile" : "ok";
            body["items"] = BuildRecentView();
            if (recentLastError != null)
            {
                body["lastError"] = recentLastError;
                recentLastError = null;
            }
        }
        WriteResponse(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json.Serialize(body)), false);
    }

}

// IFileOperation 的接口方法按 Windows SDK 的虚表顺序声明。未调用的方法仅占位。
[ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IRecycleOperation
{
    void Advise();
    void Unadvise();
    void SetOperationFlags(uint flags);
    void SetProgressMessage();
    void SetProgressDialog();
    void SetProperties();
    void SetOwnerWindow();
    void ApplyPropertiesToItem();
    void ApplyPropertiesToItems();
    void RenameItem();
    void RenameItems();
    void MoveItem();
    void MoveItems();
    void CopyItem();
    void CopyItems();
    void DeleteItem(IntPtr item, [MarshalAs(UnmanagedType.Interface)] IRecycleSink sink);
    void DeleteItems();
    void NewItem();
    void PerformOperations();
    void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
}

[ComVisible(true), Guid("04B0F1A7-9490-44BC-96E1-4296A31252E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IRecycleSink
{
    void StartOperations();
    void FinishOperations(int result);
    void PreRenameItem(uint flags, IntPtr item, IntPtr name);
    void PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr target);
    void PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
    void PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr target);
    void PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
    void PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr target);
    [PreserveSig] int PreDeleteItem(uint flags, IntPtr item);
    void PostDeleteItem(uint flags, IntPtr item, int result, IntPtr recycled);
    void PreNewItem(uint flags, IntPtr folder, IntPtr name);
    void PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attrs, int result, IntPtr target);
    void UpdateProgress(uint total, uint completed);
    void ResetTimer();
    void PauseTimer();
    void ResumeTimer();
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class RecycleOnly : IRecycleSink
{
    const uint FOFX_RECYCLEONDELETE = 0x00080000;
    const uint FOF_SILENT_NOERRORUI_NOCONFIRMATION = 0x00000414;
    const uint TSF_DELETE_RECYCLE_IF_POSSIBLE = 0x80;
    bool recycled;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IntPtr item);

    public static bool Move(string path)
    {
        Guid iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
        IntPtr item = IntPtr.Zero;
        IRecycleOperation op = null;
        try
        {
            SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
            op = (IRecycleOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3AD05575-8857-4850-9277-11B85BDB8E09")));
            RecycleOnly sink = new RecycleOnly();
            op.SetOperationFlags(FOFX_RECYCLEONDELETE | FOF_SILENT_NOERRORUI_NOCONFIRMATION);
            op.DeleteItem(item, sink);
            op.PerformOperations();
            bool aborted;
            op.GetAnyOperationsAborted(out aborted);
            return !aborted && sink.recycled;
        }
        finally
        {
            if (item != IntPtr.Zero) Marshal.Release(item);
            if (op != null) Marshal.ReleaseComObject(op);
        }
    }

    // Shell 在不能回收、准备退化成永久删除时会清掉回收标志。此时直接中止。
    public int PreDeleteItem(uint flags, IntPtr item)
    {
        return (flags & TSF_DELETE_RECYCLE_IF_POSSIBLE) != 0 ? 0 : unchecked((int)0x80004004);
    }
    public void PostDeleteItem(uint flags, IntPtr item, int result, IntPtr recycledItem)
    {
        recycled = result >= 0 && recycledItem != IntPtr.Zero;
    }
    public void StartOperations() {}
    public void FinishOperations(int result) {}
    public void PreRenameItem(uint flags, IntPtr item, IntPtr name) {}
    public void PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr target) {}
    public void PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name) {}
    public void PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr target) {}
    public void PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name) {}
    public void PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr target) {}
    public void PreNewItem(uint flags, IntPtr folder, IntPtr name) {}
    public void PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attrs, int result, IntPtr target) {}
    public void UpdateProgress(uint total, uint completed) {}
    public void ResetTimer() {}
    public void PauseTimer() {}
    public void ResumeTimer() {}
}
