# 第三方组件

桌面安装包保留各组件随附的许可文件。软件名称和商标归其各自所有者。源码仓库不含运行时二进制文件。

- [Node.js](https://nodejs.org/dist/v24.11.1/) 24.11.1，许可文件在 runtime/LICENSE。
- [CPython 独立发行版](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215) 3.12.16。Python 模块版本见 requirements.txt，许可见各包元数据。
- [LibreOffice](https://www.libreoffice.org/) 26.2.7，仅用于本机文档转换。该组件独立分发，保留其许可、版权和第三方声明。按 [MPL 2.0](https://www.mozilla.org/MPL/2.0/) 等原许可提供，可从[对应版本源码目录](https://download.documentfoundation.org/libreoffice/src/26.2.7/)获取源代码。
- Windows 包含 [Tesseract.js](https://github.com/naptha/tesseract.js) 和 [Tesseract](https://github.com/tesseract-ocr/tesseract) 中英文识别数据。引擎与语言数据使用 [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) 等原许可。依赖版本见 packaging/ocr/package-lock.json。
