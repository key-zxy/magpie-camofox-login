# Camofox Login · Magpie 远端登录

非官方页面插件。把已有的 HTTPS 授权链接交给远端 Camofox，授权结果仍由原登录程序处理。插件不读取密码、Cookie 或供应商凭据，不实现供应商登录和续期。

## 使用

在 Magpie 所在机器执行 `magpie plugin add magpie-page-camofox-login`。本地安装包可尝试 `magpie plugin add <tgz 的绝对路径>`（若客户端只支持目录，解压后选择 package 目录）。从侧栏进入「远端登录」。插件在 server 钩子启动回环服务，不启动浏览器进程。

1. 在可信的独占远端建立同端口回环转发。假设 Camofox 在远端 9377，示例为 `ssh -N -o ExitOnForwardFailure=yes -R 127.0.0.1:38476:127.0.0.1:38476 -L 127.0.0.1:9377:127.0.0.1:9377 user@host`。已有转发链可直接复用。远端浏览器须与转发端共享网络命名空间，且允许访问该回环地址。若供应商用本地 OAuth 回调，需另行转发回调端口。
2. 在本地页面粘贴原登录流程生成的授权链接，点击打开，在远端确认域名后继续。留空只打开登录页。创建成功只代表 API 返回 tabId。票据两分钟内可领取一次。请仅使用可信 Camofox 实例，它可以看到登录内容。
3. 回到本地页面点击「关闭并停服务」。仅删除本插件创建的标签页并停止插件 HTTP 服务，保留外部 SSH 与 Camofox 进程。删除报错可重试。再次使用请禁用再启用插件以重跑 server。异常退出后请手动检查遗留标签页。

## 接口

插件选项 port 默认 38476，api 默认 http://127.0.0.1:9377，可改 HTTPS 服务根地址，userId 默认 magpie。可通过 Magpie 进程环境 MAGPIE_CAMOFOX_KEY 提供 Bearer 密钥。

- GET /mount 返回 url、port、open。外部脚本可读取 url 并自行 POST /tabs，此时由脚本负责删标签。
- POST /open 接收纯文本 HTTPS 链接或空正文。POST /stop 关闭并停服。所有 POST 须带与本地服务严格匹配的 Origin，如 http://127.0.0.1:38476。Host 也须匹配，禁止改写 Origin 绕过校验。
- 同机进程可以自行设置请求头，因此只在可信环境运行，勿向公网或共享主机暴露转发端口。

Node 20+ 运行 npm test，使用本地模拟 API。
