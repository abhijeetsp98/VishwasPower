import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import TractionCompany from "../model/TractionCompany.js";
import Traction from "../model/Traction.js";
import { renameProjectInData, renameCompanyInData } from "../utils/projectNameLink.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const sanitizeName = (name) => name.replace(/\s+/g, "_").replace(/[/\\]/g, "-");

const deleteFolder = (folderPath) => {
  try {
    if (fs.existsSync(folderPath)) {
      fs.rmSync(folderPath, { recursive: true, force: true });
      console.log(`Deleted folder: ${folderPath}`);
    }
  } catch (err) {
    console.error(`Failed to delete folder ${folderPath}:`, err.message);
  }
};

const router = express.Router();

// Add a new Company
export const setNewCompanyData = async (req, res) => {
  try {
    console.log("Add new company");
    const { companyName, companyDescription } = req.body;
    console.log("Adding company with detail", companyName, companyDescription);
    const newCompany = new TractionCompany({
      companyName,
      companyDescription,
    });
    await newCompany.save();
    res.status(201).json(newCompany);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Add a new project to exisiting company
export const setCompanyData = async (req, res) => {
  try {
    const { companyName, projectName, companyProjects, userName } = req.body;
    const projectWithEvent = {
      ...companyProjects,
      lastEventUser: userName || "",
      lastEventAction: "Project Created",
      lastEventTimestamp: new Date(),
    };
    const updatedCompany = await TractionCompany.findOneAndUpdate(
      { companyName: companyName },
      { $push: { companyProjects: projectWithEvent }, updatedAt: Date.now() },
      { new: true }
    );
    if (!updatedCompany) {
      return res
        .status(404)
        .json({ message: `Project with name '${projectName}' not found.` });
    }
    res.status(200).json({
      message: `Project '${projectName}' added and linked to company '${companyName}'.`,
      project: updatedCompany,
    });
  } catch (error) {
    res.status(500).json({ message: "An internal server error occurred." });
  }
};

export const deleteProjectByName = async (req, res) => {
  try {
    const { companyName, projectName } = req.body; 
    if (!companyName || !projectName) {
      return res.status(400).json({ message: "companyName and projectName are required." });
    }
  
    // Delete from the TractionCompany model (existing functionality)
    const updatedCompany = await TractionCompany.findOneAndUpdate(
      { companyName: companyName },
      { $pull: { companyProjects: { name: projectName } }, updatedAt: Date.now() },
      { new: true }
    );

    if (!updatedCompany) {
      return res.status(404).json({
        message: `Company '${companyName}' not found or project '${projectName}' not deleted.`,
      });
    }

    // Also delete from Traction collection if it exists (case-insensitive)
    try {
      const deletedTraction = await Traction.findOneAndDelete({
        companyName: { $regex: new RegExp(`^${companyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        projectName: { $regex: new RegExp(`^${projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
      });

      if (deletedTraction) {
        console.log(`Traction data for project '${projectName}' in company '${companyName}' deleted successfully.`);
      }
    } catch (tractionError) {
      console.error("Error deleting from Traction collection:", tractionError.message);
      // Don't fail the entire operation if Traction deletion fails
    }

    // Delete photo folder for this project
    const projectFolder = path.join(
      __dirname, "..", "uploads", "TractionTransformer",
      sanitizeName(companyName), sanitizeName(projectName)
    );
    deleteFolder(projectFolder);

    res.status(200).json({
      message: `Project '${projectName}' deleted successfully from company '${companyName}' and associated Traction data.`,
      company: updatedCompany,
    });
  } catch (error) {
    console.error("Error deleting project:", error);
    res.status(500).json({ message: "An internal server error occurred." });
  }
};

export const deleteCompanyByName = async (req, res) => {
  try {
    const { companyName } = req.body; 
    if (!companyName) {
      return res.status(400).json({ message: "companyName are required." });
    }
  
    const deletedCompany = await TractionCompany.findOneAndDelete({ companyName });

    if (!deletedCompany) {
      return res.status(404).json({
        message: `Company '${companyName}' not found.`,
      });
    }

    // Delete entire photo folder for this company
    const companyFolder = path.join(
      __dirname, "..", "uploads", "TractionTransformer",
      sanitizeName(companyName)
    );
    deleteFolder(companyFolder);

    res.status(200).json({
      message: `Company '${companyName}' deleted successfully.`,
      company: deletedCompany,
    });
  } catch (error) {
    console.error("Error deleting company:", error);
    res.status(500).json({ message: "An internal server error occurred." });
  }
};

// Get all Company
export const getAllCompanyData = async (req, res) => {
  console.log("Get all Company");
  try {
    const Companies = await TractionCompany.find().sort({ createdAt: -1 });
    res.json(Companies);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const setapproveCompanyStage = async (req, res) => {
  try {
    const { companyName, projectName, stage } = req.body;
    const stageNumber = Number(stage);
    console.log(companyName, projectName, stageNumber);

    // ── Guard 1: Fetch the current project state before approving ──
    const existingCompany = await TractionCompany.findOne({
      companyName,
      "companyProjects.name": projectName,
    });

    if (!existingCompany) {
      return res.status(404).json({
        message: `Company '${companyName}' or project '${projectName}' not found.`,
      });
    }

    const project = existingCompany.companyProjects.find(
      (p) => p.name === projectName
    );

    if (!project) {
      return res.status(404).json({
        message: `Project '${projectName}' not found in company '${companyName}'.`,
      });
    }

    // ── Guard 2: Ensure the stage was actually submitted before approving ──
    const isSubmitted = project.submittedStages?.get
      ? project.submittedStages.get(String(stageNumber))
      : project.submittedStages?.[String(stageNumber)];

    if (!isSubmitted) {
      return res.status(400).json({
        message: `Stage ${stageNumber} has not been submitted yet and cannot be approved.`,
      });
    }

    // ── Guard 3: Prevent double-approval ──
    const isAlreadyApproved = project.stageApprovals?.get
      ? project.stageApprovals.get(String(stageNumber))
      : project.stageApprovals?.[String(stageNumber)];

    if (isAlreadyApproved) {
      return res.status(400).json({
        message: `Stage ${stageNumber} has already been approved.`,
      });
    }

    // ── Build update operation ──
    const { userName: approveUserName } = req.body;
    const updateOperation = {
      $set: {
        [`companyProjects.$.stageApprovals.${stageNumber}`]: true,
        "companyProjects.$.formsCompleted": 0,
        "companyProjects.$.lastEventUser": approveUserName || (req.user?.name || ""),
        "companyProjects.$.lastEventAction": `Stage ${stageNumber} Approved`,
        "companyProjects.$.lastEventTimestamp": new Date(),
        "companyProjects.$.lastApprovedUser": approveUserName || (req.user?.name || ""),
        "companyProjects.$.lastApprovedTimestamp": new Date(),
      },
    };

    if (stageNumber !== 7) {
      // Use $max to safely advance stage (prevents going backwards in race conditions)
      updateOperation.$max = {
        "companyProjects.$.stage": stageNumber + 1,
      };
      updateOperation.$set["companyProjects.$.status"] = "in-progress";
    } else {
      console.log("Stage 7 completed - project done");
      updateOperation.$set["companyProjects.$.status"] = "completed";
    }

    const updatedCompany = await TractionCompany.findOneAndUpdate(
      {
        companyName: companyName,
        "companyProjects.name": projectName,
      },
      updateOperation,
      { new: true }
    );

    if (!updatedCompany) {
      return res.status(404).json({
        message: `Company '${companyName}' or project '${projectName}' not found during update.`,
      });
    }

    res.status(200).json({
      message:
        stageNumber !== 7
          ? `Stage '${stageNumber}' for project '${projectName}' successfully approved.`
          : `Stage '${stageNumber}' for project '${projectName}' marked as completed.`,
      project: updatedCompany.companyProjects.find(
        (proj) => proj.name === projectName
      ),
    });
  } catch (error) {
    console.error("Error approving company stage:", error);
    res.status(500).json({
      message: "An internal server error occurred.",
      error: error.message,
    });
  }
};

export const rejectCompanyStage = async (req, res) => {
  console.log("Rejecting stage:")
  try {
    const { companyName, projectName, stage, rejectionReason } = req.body;
    const stageNumber = Number(stage);

    console.log("Rejecting stage:", { companyName, projectName, stageNumber, rejectionReason });

    const { userName: rejectUserName } = req.body;
    const updateOperation = {
      $set: {
        [`companyProjects.$.stageApprovals.${stageNumber}`]: false,
        [`companyProjects.$.submittedStages.${stageNumber}`]: false,
        "companyProjects.$.status": "rejected",
        "companyProjects.$.rejectionReason": rejectionReason || "No reason provided",
        "companyProjects.$.lastEventUser": rejectUserName || "",
        "companyProjects.$.lastEventAction": `Stage ${stageNumber} Rejected`,
        "companyProjects.$.lastEventTimestamp": new Date(),
      },
    };

    const updatedCompany = await TractionCompany.findOneAndUpdate(
      {
        companyName: companyName,
        "companyProjects.name": projectName,
      },
      updateOperation,
      {
        new: true, // return updated doc
      }
    );

    if (!updatedCompany) {
      return res.status(404).json({
        message: `Company '${companyName}' or project '${projectName}' not found.`,
      });
    }

    res.status(200).json({
      message: `Stage '${stageNumber}' for project '${projectName}' has been rejected.`,
      project: updatedCompany.companyProjects.find(
        (proj) => proj.name === projectName
      ),
    });
  } catch (error) {
    console.error("Error rejecting company stage:", error);
    res.status(500).json({
      message: "An internal server error occurred while rejecting the project stage.",
      error: error.message,
    });
  }
};


// Edit project name
export const editProjectName = async (req, res) => {
  try {
    const { companyName, oldProjectName, newProjectName } = req.body;

    // Validate required fields
    if (!companyName || !oldProjectName || !newProjectName) {
      return res.status(400).json({ 
        message: "Company name, old project name, and new project name are required" 
      });
    }

    // Check if the company exists
    const existingCompany = await TractionCompany.findOne({ companyName });
    if (!existingCompany) {
      return res.status(404).json({ 
        message: `Company with name '${companyName}' not found` 
      });
    }

    // Check if the old project exists in the company
    const projectExists = existingCompany.companyProjects.some(
      project => project.name === oldProjectName
    );
    if (!projectExists) {
      return res.status(404).json({ 
        message: `Project with name '${oldProjectName}' not found in company '${companyName}'` 
      });
    }

    // Check if the new project name already exists in the same company
    const duplicateProject = existingCompany.companyProjects.some(
      project => project.name === newProjectName
    );
    if (duplicateProject) {
      return res.status(400).json({ 
        message: `Project with name '${newProjectName}' already exists in company '${companyName}'` 
      });
    }

    // Rename the DATA document FIRST, then the list.
    //
    // Order matters and must not be swapped back. If the data rename fails we
    // return before touching the list, so both sides keep the OLD name and the
    // project stays readable. Renaming the list first (what this code used to
    // do) means a failure here leaves the list pointing at a name no data
    // document carries — the forms become unreachable and the UI renders blank,
    // which is indistinguishable from deleted data to the customer.
    // See utils/projectNameLink.js for the full incident note.
    let dataRename;
    try {
      dataRename = await renameProjectInData(
        Traction,
        companyName,
        oldProjectName,
        newProjectName
      );
    } catch (tractionError) {
      console.error("Error renaming Traction data:", tractionError.message);
      return res.status(500).json({
        message: `Could not rename the saved form data for '${oldProjectName}'. The project was NOT renamed, so its data is unchanged and still accessible.`,
      });
    }

    // A project whose forms were never saved has no data document, so
    // existed === 0 is fine. What is never acceptable is finding data and
    // failing to move all of it.
    if (dataRename.existed > 0 && dataRename.renamed !== dataRename.existed) {
      console.error(
        `Partial rename for '${oldProjectName}': matched ${dataRename.existed}, updated ${dataRename.renamed}`
      );
      return res.status(500).json({
        message: `Could not rename the saved form data for '${oldProjectName}'. The project was NOT renamed, so its data is unchanged and still accessible.`,
      });
    }

    // Update the project name in the company's projects array
    const { userName: renameUserName } = req.body;
    const updatedCompany = await TractionCompany.findOneAndUpdate(
      {
        companyName: companyName,
        "companyProjects.name": oldProjectName
      },
      {
        $set: {
          "companyProjects.$.name": newProjectName,
          "companyProjects.$.lastEventUser": renameUserName || "",
          "companyProjects.$.lastEventAction": "Project Renamed",
          "companyProjects.$.lastEventTimestamp": new Date(),
          updatedAt: Date.now()
        }
      },
      { new: true }
    );

    // The list update is the second half of the pair. If it did not apply, put
    // the data name back so the two sides stay consistent.
    if (!updatedCompany) {
      if (dataRename.renamed > 0) {
        await renameProjectInData(
          Traction,
          companyName,
          newProjectName,
          oldProjectName
        ).catch((revertError) =>
          console.error("Revert of data rename failed:", revertError.message)
        );
      }
      return res.status(500).json({
        message: `Could not update the project list for '${oldProjectName}'. The rename was rolled back; the project is unchanged.`,
      });
    }

    res.status(200).json({
      message: `Project name updated successfully from '${oldProjectName}' to '${newProjectName}' in company '${companyName}'.`,
      company: updatedCompany,
    });
  } catch (error) {
    console.error("Error editing project name:", error.message);
    res.status(500).json({ message: "An internal server error occurred." });
  }
};

// Edit company name
export const editCompanyName = async (req, res) => {
  try {
    const { oldCompanyName, newCompanyName } = req.body;

    // Validate required fields
    if (!oldCompanyName || !newCompanyName) {
      return res.status(400).json({ 
        message: "Both old company name and new company name are required" 
      });
    }

    // Check if the old company exists
    const existingCompany = await TractionCompany.findOne({ companyName: oldCompanyName });
    if (!existingCompany) {
      return res.status(404).json({ 
        message: `Company with name '${oldCompanyName}' not found` 
      });
    }

    // Check if the new company name already exists
    const duplicateCompany = await TractionCompany.findOne({ companyName: newCompanyName });
    if (duplicateCompany) {
      return res.status(400).json({ 
        message: `Company with name '${newCompanyName}' already exists` 
      });
    }

    // Rename the DATA documents FIRST — same ordering rule as editProjectName,
    // and it matters more here: a company rename that misses orphans EVERY
    // project under that company at once, not just one.
    let dataRename;
    try {
      dataRename = await renameCompanyInData(Traction, oldCompanyName, newCompanyName);
    } catch (tractionError) {
      console.error("Error renaming Traction data:", tractionError.message);
      return res.status(500).json({
        message: `Could not rename the saved form data for '${oldCompanyName}'. The company was NOT renamed, so its projects are unchanged and still accessible.`,
      });
    }

    if (dataRename.existed > 0 && dataRename.renamed !== dataRename.existed) {
      console.error(
        `Partial rename for company '${oldCompanyName}': matched ${dataRename.existed}, updated ${dataRename.renamed}`
      );
      return res.status(500).json({
        message: `Could not rename the saved form data for '${oldCompanyName}'. The company was NOT renamed, so its projects are unchanged and still accessible.`,
      });
    }

    // Update the company name
    const updatedCompany = await TractionCompany.findOneAndUpdate(
      { companyName: oldCompanyName },
      {
        $set: {
          companyName: newCompanyName,
          updatedAt: Date.now()
        }
      },
      { new: true }
    );

    if (!updatedCompany) {
      if (dataRename.renamed > 0) {
        await renameCompanyInData(Traction, newCompanyName, oldCompanyName).catch(
          (revertError) => console.error("Revert of data rename failed:", revertError.message)
        );
      }
      return res.status(500).json({
        message: `Could not update the company list for '${oldCompanyName}'. The rename was rolled back; the company is unchanged.`,
      });
    }

    res.status(200).json({
      message: `Company name updated successfully from '${oldCompanyName}' to '${newCompanyName}'.`,
      company: updatedCompany,
    });
  } catch (error) {
    console.error("Error editing company name:", error.message);
    res.status(500).json({ message: "An internal server error occurred." });
  }
};

// Delete a Company by ID
export const deleteCompanyByID = async (req, res) => {
  try {
    await TractionCompany.findByIdAndDelete(req.params.id);
    res.json({ message: "Company deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const setFormsCompleted = async (req, res) => {
  try {
    const { companyName, projectName, formsCompleted, status, stage } = req.body;
    const stageNumber = Number(stage);

    // ── Guard: Prevent re-submission of an already-approved stage ──
    // Note: stageNumber can be 0 (Unloading), so check != null not !stageNumber
    if (stageNumber != null && status === "pending-approval") {
      const existingCompany = await TractionCompany.findOne({
        companyName,
        "companyProjects.name": projectName,
      });

      const project = existingCompany?.companyProjects.find(
        (p) => p.name === projectName
      );

      if (project) {
        const isAlreadyApproved = project.stageApprovals?.get
          ? project.stageApprovals.get(String(stageNumber))
          : project.stageApprovals?.[String(stageNumber)];

        if (isAlreadyApproved) {
          return res.status(400).json({
            message: `Stage ${stageNumber} is already approved and cannot be resubmitted.`,
          });
        }
      }
    }

    // ── Build update operation ──
    // Only set the specific stage flag — do NOT overwrite the entire map.
    // This prevents race conditions where concurrent submissions corrupt other stages.
    const updateFields = {};
    const { userName, eventAction } = req.body;
    const updateSets = {
      "companyProjects.$.lastActivity": new Date(),
      "companyProjects.$.lastEventUser": userName || "",
      "companyProjects.$.lastEventAction": eventAction || (stageNumber != null ? `Stage ${stageNumber} Submitted` : "Forms Updated"),
      "companyProjects.$.lastEventTimestamp": new Date(),
      "companyProjects.$.lastSubmittedUser": userName || "",
      "companyProjects.$.lastSubmittedTimestamp": new Date(),
    };

    updateFields["$max"] = {
      "companyProjects.$.formsCompleted": formsCompleted,
    };

    if (status) {
      updateSets["companyProjects.$.status"] = status;
    }

    // Set only the submitted stage flag (not the whole map)
    // Note: stageNumber can be 0 (Unloading), so check != null not !stageNumber
    if (stageNumber != null) {
      updateSets[`companyProjects.$.submittedStages.${stageNumber}`] = true;
    }

    updateFields["$set"] = updateSets;
    console.log("setFormsCompleted updateSets:", updateSets);

    const updatedCompany = await TractionCompany.findOneAndUpdate(
      {
        companyName: companyName,
        "companyProjects.name": projectName,
      },
      updateFields,
      { new: true }
    );

    if (!updatedCompany) {
      return res.status(404).json({
        message: `Company '${companyName}' or project '${projectName}' not found.`,
      });
    }

    res.status(200).json({
      message: `Forms completed and status for project '${projectName}' successfully updated.`,
      project: updatedCompany.companyProjects.find(
        (proj) => proj.name === projectName
      ),
    });
  } catch (error) {
    console.error("Error updating forms completed and status:", error);
    res.status(500).json({
      message: "An internal server error occurred.",
      error: error.message,
    });
  }
};

export default router;
